"""Hermetic contract tests. No Twilio, speech or Busola live request is made."""
import asyncio
import importlib.util
from pathlib import Path
import sys
import unittest
from urllib.parse import urlencode
from xml.etree.ElementTree import fromstring
import httpx
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

spec = importlib.util.spec_from_file_location('cammy_busola_phone', Path(__file__).with_name('cammy_busola_phone.py'))
phone = importlib.util.module_from_spec(spec); sys.modules[spec.name] = phone; spec.loader.exec_module(phone)
CALL = 'CA'+'1'*32; OTHER_CALL='CA'+'2'*32; STREAM='MZ'+'3'*32; ACCOUNT='AC'+'4'*32
CONFIG = phone.PhoneConfig('https://busola.example.com', 'fixture-token', ACCOUNT)


def signed_form(config=CONFIG, call=CALL):
    form = {'CallSid': [call], 'AccountSid': [ACCOUNT], 'From': ['+15555550100']}
    body = urlencode([(k,v) for k,values in form.items() for v in values])
    headers = {'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': phone.signature(config.auth_token, config.entry_url, form)}
    return body, headers


class SignatureAndRoutes(unittest.TestCase):
    def setUp(self):
        self.calls=[]
        async def run(ws, call, stream, config):
            self.calls.append((call,stream,config.prefix))
            await ws.send_json({'busola_only': True})
        self.app=phone.create_app(CONFIG,run_call=run)
        self.client=TestClient(self.app)

    def ticket(self):
        body, headers=signed_form();r=self.client.post(CONFIG.prefix+'/entry',content=body,headers=headers)
        self.assertEqual(r.status_code,200)
        stream=fromstring(r.text).find('Connect/Stream')
        self.assertEqual(stream.attrib['url'],CONFIG.ws_url)
        self.assertNotIn('Cammy',r.text)
        return stream.find('Parameter').attrib['value']

    def start(self,ticket,call=CALL,account=ACCOUNT):
        return {'event':'start','start':{'callSid':call,'streamSid':STREAM,'accountSid':account,'customParameters':{'ticket':ticket}}}

    def ws_headers(self):
        return {'x-twilio-signature':phone.signature(CONFIG.auth_token,CONFIG.origin+CONFIG.prefix+'/ws')}

    def test_unsigned_webhook_cannot_issue_stream(self):
        body,_=signed_form();r=self.client.post(CONFIG.prefix+'/entry',content=body,headers={'content-type':'application/x-www-form-urlencoded'})
        self.assertEqual(r.status_code,403);self.assertEqual(self.calls,[])

    def test_tampered_form_cannot_issue_stream(self):
        body,headers=signed_form();r=self.client.post(CONFIG.prefix+'/entry',content=body.replace(CALL,OTHER_CALL),headers=headers)
        self.assertEqual(r.status_code,403)

    def test_forged_forwarded_host_is_not_signature_authority(self):
        body,headers=signed_form();headers['x-twilio-signature']=phone.signature(CONFIG.auth_token,'https://attacker.example'+CONFIG.prefix+'/entry',{'CallSid':[CALL],'AccountSid':[ACCOUNT],'From':['+15555550100']});headers['x-forwarded-host']='attacker.example'
        self.assertEqual(self.client.post(CONFIG.prefix+'/entry',content=body,headers=headers).status_code,403)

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
            seen.append(request.headers.get('cookie'))
            return httpx.Response(200,json={'reply':'Hello','conversationToken':'c'*43},headers={'set-cookie':'busola_session='+'b'*43})
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            session=phone.BusolaConversation(CONFIG.busola_url,client=client,session_cookie='a'*43)
            with self.assertRaises(ValueError):await session.ask('Resume my trip.')
            self.assertEqual(seen,['busola_session='+'a'*43])
            self.assertEqual(session.cookie,'a'*43);self.assertEqual(session.messages,[])
        with self.assertRaises(ValueError):phone.BusolaConversation(CONFIG.busola_url,client=object(),session_cookie='caller-id')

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


if __name__=='__main__':unittest.main()
