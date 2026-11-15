"""Hermetic contract tests. No Twilio, speech or Busola live request is made."""
import asyncio
import importlib.util
from pathlib import Path
import sys
import unittest
import asyncio
from urllib.parse import urlencode, parse_qs
from xml.etree.ElementTree import fromstring
import httpx
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

spec = importlib.util.spec_from_file_location('cammy_busola_phone', Path(__file__).with_name('cammy_busola_phone.py'))
phone = importlib.util.module_from_spec(spec); sys.modules[spec.name] = phone; spec.loader.exec_module(phone)
CALL = 'CA'+'1'*32; OTHER_CALL='CA'+'2'*32; STREAM='MZ'+'3'*32; ACCOUNT='AC'+'4'*32
CONFIG = phone.PhoneConfig('https://busola.example.com', 'fixture-token', ACCOUNT,outbound_token='server-fixture',from_number='+15555550100')


def signed_form(config=CONFIG, call=CALL, context='unknown'):
    form = {'CallSid': [call], 'AccountSid': [ACCOUNT], 'To': ['+15555550101']}
    body = urlencode([(k,v) for k,values in form.items() for v in values])
    headers = {'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': phone.signature(config.auth_token, config.entry_url+'/'+context, form)}
    return body, headers


class SignatureAndRoutes(unittest.TestCase):
    def setUp(self):
        self.calls=[]
        async def run(ws, call, stream, config, **binding):
            self.calls.append((call,stream,config.prefix))
            self.assertEqual(binding['session_cookie'],'a'*43)
            self.assertEqual(binding['purpose'],'Discuss Lisbon')
            await ws.send_json({'busola_only': True})
        self.requests=[]
        def carrier(req):
            self.requests.append(req)
            return httpx.Response(201,json={'sid':CALL})
        self.transport_client=httpx.AsyncClient(transport=httpx.MockTransport(carrier))
        self.app=phone.FastAPI()
        phone.install_routes(self.app,CONFIG,run_call=run,outbound_client=self.transport_client)
        self.client=TestClient(self.app)

    def context(self):
        r=self.client.post(CONFIG.prefix+'/outbound',json={'to':'+15555550101','sessionCookie':'a'*43,'purpose':'Discuss Lisbon'},headers={'authorization':'Bearer server-fixture'})
        self.assertEqual(r.status_code,200)
        self.assertEqual(r.json()['persona'],'Cammy Busola Travel Agent')
        fields=parse_qs(self.requests[-1].content.decode())
        self.assertEqual(fields['From'],['+15555550100'])
        return fields['Url'][0].split('/')[-1]

    def ticket(self):
        context=self.context()
        body, headers=signed_form(context=context);r=self.client.post(CONFIG.prefix+'/entry/'+context,content=body,headers=headers)
        self.assertEqual(r.status_code,200)
        stream=fromstring(r.text).find('Connect/Stream')
        self.assertEqual(stream.attrib['url'],CONFIG.ws_url)
        self.assertNotIn('Cammy',r.text)
        return stream.find('Parameter').attrib['value']

    def start(self,ticket,call=CALL,account=ACCOUNT):
        return {'event':'start','start':{'callSid':call,'streamSid':STREAM,'accountSid':account,'customParameters':{'ticket':ticket}}}

    def ws_headers(self):
        return {'x-twilio-signature':phone.signature(CONFIG.auth_token,CONFIG.origin+CONFIG.prefix+'/ws')}

    def test_self_call_is_rejected(self):
        response=self.client.post(CONFIG.prefix+'/outbound',json={'to':CONFIG.from_number,'sessionCookie':'a'*43},headers={'authorization':'Bearer server-fixture'})
        self.assertEqual(response.status_code,400);self.assertEqual(self.requests,[])

    def test_health_has_no_secrets_or_number(self):
        self.assertEqual(self.client.get(CONFIG.prefix+'/health').json(),{'ready':True,'numberConfigured':True,'persona':'Cammy Busola Travel Agent'})

    def test_callback_before_carrier_ack_preserves_success(self):
        app=phone.FastAPI(); callback_receipts=[]
        async def carrier(request):
            fields=parse_qs(request.content.decode());context=fields['Url'][0].split('/')[-1]
            body,headers=signed_form(context=context)
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://127.0.0.1') as local:
                response=await local.post(CONFIG.prefix+'/entry/'+context,content=body,headers=headers)
                callback_receipts.append(response.status_code)
            return httpx.Response(201,json={'sid':CALL})
        transport=httpx.AsyncClient(transport=httpx.MockTransport(carrier))
        phone.install_routes(app,CONFIG,outbound_client=transport)
        response=TestClient(app).post(CONFIG.prefix+'/outbound',json={'to':'+15555550101','sessionCookie':'a'*43},headers={'authorization':'Bearer server-fixture'})
        self.assertEqual(callback_receipts,[200]);self.assertEqual(response.status_code,200);self.assertEqual(response.json()['callSid'],CALL)

    def test_outbound_requires_server_auth(self):
        self.assertEqual(self.client.post(CONFIG.prefix+'/outbound',json={}).status_code,403)
        self.assertEqual(self.requests,[])

    def test_callback_requires_matching_origin_context(self):
        context=self.context();body,headers=signed_form(call=OTHER_CALL,context=context)
        self.assertEqual(self.client.post(CONFIG.prefix+'/entry/'+context,content=body,headers=headers).status_code,403)

    def test_unsigned_webhook_cannot_issue_stream(self):
        body,_=signed_form();r=self.client.post(CONFIG.prefix+'/entry/unknown',content=body,headers={'content-type':'application/x-www-form-urlencoded'})
        self.assertEqual(r.status_code,403);self.assertEqual(self.calls,[])

    def test_tampered_form_cannot_issue_stream(self):
        body,headers=signed_form();r=self.client.post(CONFIG.prefix+'/entry/unknown',content=body.replace(CALL,OTHER_CALL),headers=headers)
        self.assertEqual(r.status_code,403)

    def test_forged_forwarded_host_is_not_signature_authority(self):
        body,headers=signed_form();headers['x-twilio-signature']=phone.signature(CONFIG.auth_token,'https://attacker.example'+CONFIG.prefix+'/entry',{'CallSid':[CALL],'AccountSid':[ACCOUNT],'From':['+15555550100']});headers['x-forwarded-host']='attacker.example'
        self.assertEqual(self.client.post(CONFIG.prefix+'/entry/unknown',content=body,headers=headers).status_code,403)

    def test_valid_stream_reaches_only_busola_runner(self):
        ticket=self.ticket()
        with self.client.websocket_connect(CONFIG.prefix+'/ws',headers=self.ws_headers()) as ws:
            ws.send_json({'event':'connected'});ws.send_json(self.start(ticket));self.assertTrue(ws.receive_json()['busola_only'])
        self.assertEqual(self.calls,[(CALL,STREAM,CONFIG.prefix)])

    def test_unsigned_websocket_is_refused_before_speech_pipeline(self):
        with self.assertRaises(WebSocketDisconnect):
            with self.client.websocket_connect(CONFIG.prefix+'/ws'):pass
        self.assertEqual(self.calls,[])

    def test_ticket_wrong_call_is_refused_and_no_runner_created(self):
        ticket=self.ticket()
        with self.client.websocket_connect(CONFIG.prefix+'/ws',headers=self.ws_headers()) as ws:
            ws.send_json(self.start(ticket,call=OTHER_CALL))
            with self.assertRaises(WebSocketDisconnect):ws.receive_json()
        self.assertEqual(self.calls,[])

    def test_ticket_is_consumed_once(self):
        ticket=self.ticket()
        for attempt in range(2):
            with self.client.websocket_connect(CONFIG.prefix+'/ws',headers=self.ws_headers()) as ws:
                ws.send_json(self.start(ticket))
                if attempt==0:self.assertTrue(ws.receive_json()['busola_only'])
                else:
                    with self.assertRaises(WebSocketDisconnect):ws.receive_json()
        self.assertEqual(len(self.calls),1)

    def test_existing_cammy_default_routes_are_not_installed_or_redirected(self):
        self.assertEqual(self.client.post('/phone/entry').status_code,404)
        self.assertEqual(self.client.post('/twilio/voice').status_code,404)

    def test_expired_ticket_cannot_start(self):
        now=[0.0];store=phone.StreamTickets(clock=lambda:now[0]);t=store.issue(CALL,ACCOUNT);now[0]=61
        with self.assertRaises(PermissionError):store.consume(t,CALL,ACCOUNT)

    def test_configuration_has_no_external_chat_target(self):
        with self.assertRaises(ValueError):phone.PhoneConfig('https://busola.example.com','token',ACCOUNT,busola_url='https://other.example.com')
        with self.assertRaises(ValueError):phone.PhoneConfig('http://busola.example.com','token',ACCOUNT)


class ConversationTests(unittest.IsolatedAsyncioTestCase):
    async def test_cookie_token_and_accepted_messages_roundtrip(self):
        seen=[]
        def handler(request):
            import json
            body=json.loads(request.content);seen.append((dict(request.headers),body))
            return httpx.Response(200,json={'reply':'Busola travel reply','spokenReply':'Here is your travel reply.','conversationToken':'c'*43},headers={'set-cookie':'busola_session='+'a'*43+'; Path=/; HttpOnly; Secure'})
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            session=phone.BusolaConversation(CONFIG.busola_url,client=client)
            self.assertEqual(await session.ask('Plan Lisbon.'),'Here is your travel reply.')
            await session.ask('Cut the budget by €250.')
            self.assertEqual(seen[1][0]['cookie'],'busola_session='+'a'*43)
            self.assertEqual(seen[1][1]['conversationToken'],'c'*43)
            self.assertEqual(seen[1][1]['messages'][0],{'role':'user','content':'Plan Lisbon.'})
            self.assertEqual(seen[1][1]['messages'][1],{'role':'assistant','content':'Busola travel reply'})
            self.assertEqual(seen[0][0]['origin'],CONFIG.busola_url)
            self.assertFalse(any(k in seen[1][1] for k in ['owner','brain','model','system']))
            await session.close();self.assertIsNone(session.cookie);self.assertEqual(session.messages,[])

    async def test_separate_calls_do_not_share_cookie_or_history(self):
        def handler(request):return httpx.Response(200,json={'reply':'Hello','conversationToken':'c'*43},headers={'set-cookie':'busola_session='+'a'*43})
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            a=phone.BusolaConversation(CONFIG.busola_url,client=client);b=phone.BusolaConversation(CONFIG.busola_url,client=client)
            await a.ask('My private trip.')
            self.assertIsNone(b.cookie);self.assertEqual(b.messages,[]);self.assertIsNone(b.token)

    async def test_trusted_binding_is_sent_and_cannot_be_overwritten(self):
        seen=[]
        def handler(request):
            if request.method=='GET':return httpx.Response(200,content=b'null',headers={'content-type':'application/json'})
            seen.append(request.headers.get('cookie'))
            return httpx.Response(200,json={'reply':'Hello','conversationToken':'c'*43},headers={'set-cookie':'busola_session='+'b'*43})
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            session=phone.BusolaConversation(CONFIG.busola_url,client=client,session_cookie='a'*43)
            with self.assertRaises(ValueError):await session.ask('Resume my trip.')
            self.assertEqual(seen,['busola_session='+'a'*43])
            self.assertEqual(session.cookie,'a'*43);self.assertEqual(session.messages,[])
        with self.assertRaises(ValueError):phone.BusolaConversation(CONFIG.busola_url,client=object(),session_cookie='caller-id')

    async def test_bootstrap_restores_history_and_signed_persona(self):
        seen=[]
        def handler(request):
            if request.method=='GET':
                self.assertEqual(request.url.params.get('tripId'),'saved-trip-fixture')
                return httpx.Response(200,json={'messages':[{'role':'user','content':'Keep Alfama, budget 5250'}],'conversationToken':'c'*43})
            import json,hmac,hashlib
            body=json.loads(request.content);seen.append(body)
            stamp=request.headers['x-busola-persona-at']
            signed='busola-persona-v1\n'+stamp+'\nCammy Busola Travel Agent\n'+request.headers['cookie']+'\n'+request.content.decode()
            self.assertEqual(request.headers['x-busola-persona-signature'],hmac.new(b'admin-fixture',signed.encode(),hashlib.sha256).hexdigest())
            return httpx.Response(200,json={'reply':'I remember Alfama','conversationToken':'c'*43})
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            session=phone.BusolaConversation(CONFIG.busola_url,client=client,session_cookie='a'*43,persona_key='admin-fixture',purpose='Discuss Lisbon transfers',trip_id='saved-trip-fixture')
            await session.ask('Discuss my plan')
            self.assertEqual(seen[0]['messages'][0]['content'],'Keep Alfama, budget 5250')
            self.assertEqual(seen[0]['conversationToken'],'c'*43)
            self.assertEqual(seen[0]['channelPurpose'],'Discuss Lisbon transfers')
            self.assertEqual(seen[0]['tripId'],'saved-trip-fixture')

    async def test_failed_chat_is_not_replayed_or_committed(self):
        calls=[]
        def handler(request):calls.append(request);return httpx.Response(504,text='timeout')
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            session=phone.BusolaConversation(CONFIG.busola_url,client=client)
            with self.assertRaises(RuntimeError):await session.ask('Help me plan.')
            self.assertEqual(len(calls),1);self.assertEqual(session.messages,[])

    async def test_sse_final_and_unavailable_reply_are_not_fabricated(self):
        raw=b'event: progress\ndata: {"stage":"thinking"}\n\nevent: done\ndata: {"body":{"reply":"Actual Busola reply"}}\n\n'
        self.assertEqual(phone.decode_chat(raw,'text/event-stream')['reply'],'Actual Busola reply')
        with self.assertRaises(ValueError):phone.decode_chat(b'{"reply":null}','application/json')


class AudioPipelineTests(unittest.IsolatedAsyncioTestCase):
    async def test_real_vad_and_segmented_whisper_audio_pipeline(self):
        import io,wave
        from pipecat.audio.vad.silero import SileroVADAnalyzer
        from pipecat.processors.audio.vad_processor import VADProcessor
        from pipecat.processors.frame_processor import FrameProcessor
        from pipecat.pipeline.pipeline import Pipeline
        from pipecat.pipeline.task import PipelineTask,PipelineParams
        from pipecat.pipeline.runner import PipelineRunner
        from pipecat.frames.frames import InputAudioRawFrame,VADUserStartedSpeakingFrame,VADUserStoppedSpeakingFrame,TranscriptionFrame,EndFrame
        _,STT,_=phone.load_speech(phone.DEFAULT_SPEECH_ROOT)
        class Speech:
            def __init__(self):self.wavs=[]
            async def transcribe(self,audio):
                self.wavs.append(audio)
                with wave.open(io.BytesIO(audio)) as wav:
                    assert wav.getframerate()==16000 and wav.getnchannels()==1 and wav.getnframes()>0
                return 'Keep Alfama and my 5250 euro budget'
        speech=Speech();heard=[];received=asyncio.Event()
        class Sink(FrameProcessor):
            async def process_frame(self,frame,direction):
                await super().process_frame(frame,direction)
                if isinstance(frame,TranscriptionFrame):heard.append(frame.text);received.set()
                await self.push_frame(frame,direction)
        vad=VADProcessor(vad_analyzer=SileroVADAnalyzer())
        task=PipelineTask(Pipeline([vad,STT(speech),Sink()]),params=PipelineParams(audio_in_sample_rate=16000,audio_out_sample_rate=24000),cancel_on_idle_timeout=False)
        running=asyncio.create_task(PipelineRunner(handle_sigint=False).run(task))
        try:
            # Real Silero receives PCM silence: it must not invent a transcript.
            for _ in range(8):await task.queue_frame(InputAudioRawFrame(audio=b'\x00\x00'*512,sample_rate=16000,num_channels=1))
            await asyncio.sleep(.08);self.assertEqual(heard,[])
            # Explicit detected-speech boundaries exercise installed segmented STT;
            # synthetic PCM is not misrepresented as recognizable human speech.
            await task.queue_frame(VADUserStartedSpeakingFrame())
            await task.queue_frame(InputAudioRawFrame(audio=b'\x10\x00'*1600,sample_rate=16000,num_channels=1))
            await task.queue_frame(VADUserStoppedSpeakingFrame())
            await asyncio.wait_for(received.wait(),3)
            self.assertEqual(heard,['Keep Alfama and my 5250 euro budget']);self.assertEqual(len(speech.wavs),1)
            await task.queue_frame(EndFrame());await asyncio.wait_for(running,3)
        finally:
            if not running.done():await task.cancel();await running


if __name__=='__main__':unittest.main()
