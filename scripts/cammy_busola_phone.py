"""Isolated, inactive Busola telephone adapter using Cammy's Twilio/speech transport.

Outbound calls originate only from an authenticated Busola server request.
No number purchase, Cammy owner brain, or independent model client. All reasoning
continues through Busola /api/chat -> Headroom -> OmniRoute.
"""
from __future__ import annotations

import asyncio
import base64
from dataclasses import dataclass
import hashlib
import hmac
import importlib.util
from http.cookies import SimpleCookie
import json
import os
from pathlib import Path
import re
import secrets
import time
from urllib.parse import parse_qs, urlsplit
from xml.etree.ElementTree import Element, SubElement, tostring

from fastapi import FastAPI, Request, WebSocket
from fastapi.responses import Response
import httpx

# Separately supplied speech modules (speech.py, speech_services.py); see External-Dependencies.
DEFAULT_SPEECH_ROOT = Path(os.environ.get('BUSOLA_PHONE_SPEECH_ROOT', 'external/phone-speech'))
TRANSPORT_KEYS = ('TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PHONE_NUMBER', 'TWILIO_NUMBER_LOCAL', 'ADMIN_TOKEN')


def secrets_file_path() -> Path | None:
    """Same contract as src/lib/runtime-config.mjs: no default path to any machine's vault."""
    value = os.environ.get('BUSOLA_SECRETS_FILE') or os.environ.get('CAMMY_SECRET_VAULT_PATH')
    return Path(value) if value else None
CALL_RE = re.compile(r'CA[0-9a-fA-F]{32}')
STREAM_RE = re.compile(r'MZ[0-9a-fA-F]{32}')
COOKIE_RE = re.compile(r'[A-Za-z0-9_-]{43}')


def read_transport_secrets(path: Path | None = None) -> dict[str, str]:
    """Read only Twilio transport keys; never load Cammy identity data.

    Environment variables of the same name take precedence over the secrets file."""
    found: dict[str, str] = {}
    path = path or secrets_file_path()
    lines = path.read_text().splitlines() if path else []
    for line in lines:
        match = re.fullmatch(r'\s*(?:export\s+)?(TWILIO_ACCOUNT_SID|TWILIO_AUTH_TOKEN|TWILIO_PHONE_NUMBER|TWILIO_NUMBER_LOCAL|ADMIN_TOKEN)\s*=\s*(.*?)\s*', line)
        if match:
            key, value = match.groups()
            if key in found:
                raise ValueError('Duplicate transport credential')
            found[key] = value.strip('\"\'')
    for key in TRANSPORT_KEYS:
        if os.environ.get(key):
            found[key] = os.environ[key].strip()
    return found


@dataclass(frozen=True)
class PhoneConfig:
    public_origin: str
    auth_token: str
    account_sid: str
    busola_url: str = 'http://127.0.0.1:3221'
    prefix: str = '/busola/phone'
    speech_root: Path = DEFAULT_SPEECH_ROOT
    max_call_seconds: int = 1800
    outbound_token: str = ''
    from_number: str = ''

    def __post_init__(self):
        public = urlsplit(self.public_origin)
        local = urlsplit(self.busola_url)
        if public.scheme != 'https' or not public.hostname or public.path not in {'', '/'} or public.query or public.fragment or public.username or public.password or public.port not in {None, 443}:
            raise ValueError('Explicit HTTPS public origin required')
        if local.scheme != 'http' or local.hostname not in {'127.0.0.1', '::1'} or local.path not in {'', '/'} or local.query or local.fragment or local.username or local.password:
            raise ValueError('Busola target must be loopback HTTP')
        if not re.fullmatch(r'/[a-z0-9/-]+', self.prefix) or self.prefix.endswith('/'):
            raise ValueError('Explicit route prefix required')
        if not self.auth_token or not re.fullmatch(r'AC[0-9a-fA-F]{32}', self.account_sid):
            raise ValueError('Existing Twilio transport configuration required')
        if not 30 <= self.max_call_seconds <= 3600:
            raise ValueError('Invalid call duration')

    @property
    def origin(self):
        return self.public_origin.rstrip('/')

    @property
    def entry_url(self):
        return self.origin + self.prefix + '/entry'

    @property
    def ws_url(self):
        return 'wss://' + urlsplit(self.origin).netloc + self.prefix + '/ws'


def signature(token: str, url: str, params: dict[str, list[str]] | None = None) -> str:
    """Twilio form/WSS signing shape, using configured external URL only."""
    value = url
    for key in sorted(params or {}):
        for item in sorted(set(params[key])):
            value += key + item
    return base64.b64encode(hmac.new(token.encode(), value.encode(), hashlib.sha1).digest()).decode()


def verified_signature(token: str, url: str, supplied: str, params=None) -> bool:
    return bool(supplied) and hmac.compare_digest(signature(token, url, params), supplied)


class StreamTickets:
    """One-use call-bound stream tickets; no owner/caller persona classification."""
    def __init__(self, clock=time.time):
        self.clock = clock
        self.rows: dict[str, dict] = {}

    def issue(self, call_sid: str, account_sid: str):
        self.rows = {k: v for k, v in self.rows.items() if v['expires'] > self.clock()}
        if not CALL_RE.fullmatch(call_sid) or len(self.rows) >= 100:
            raise ValueError('Invalid or excessive pending stream')
        token = secrets.token_urlsafe(32)
        self.rows[token] = {'call_sid': call_sid, 'account_sid': account_sid, 'expires': self.clock()+60}
        return token

    def consume(self, token: str, call_sid: str, account_sid: str):
        row = self.rows.get(token)
        if not row or row['expires'] <= self.clock() or row['call_sid'] != call_sid or row['account_sid'] != account_sid:
            raise PermissionError('Stream ticket does not match call')
        del self.rows[token]
        return row


def decode_chat(raw: bytes, content_type: str) -> dict:
    if len(raw) > 2_000_000:
        raise ValueError('Busola response exceeded bound')
    if 'text/event-stream' in content_type:
        frames = []
        for line in raw.decode().splitlines():
            if line.startswith('data:'):
                item = json.loads(line[5:])
                if isinstance(item, dict) and isinstance(item.get('body'), dict):
                    frames.append(item['body'])
        if not frames:
            raise ValueError('Missing final Busola response')
        result = frames[-1]
    else:
        result = json.loads(raw)
    if not isinstance(result, dict) or not isinstance(result.get('reply'), str) or not result['reply'].strip():
        raise ValueError('Missing real Busola reply')
    return result


class BusolaConversation:
    """A single call's browser-equivalent cookie and accepted-conversation ledger."""
    def __init__(self, url: str, *, client=None, session_cookie: str | None = None, persona_key: str = '', purpose: str = '', trip_id: str | None = None):
        if not isinstance(purpose,str) or len(purpose)>600: raise ValueError('Invalid call purpose')
        if trip_id is not None and (not isinstance(trip_id,str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,120}',trip_id)): raise ValueError('Invalid trip binding')
        self.trip_id=trip_id
        self.purpose=purpose
        self.persona_key = persona_key
        self.bootstrapped = session_cookie is None
        self.url = url.rstrip('/')
        self.client = client or httpx.AsyncClient(timeout=httpx.Timeout(270, connect=3), trust_env=False, follow_redirects=False)
        self.owns_client = client is None
        if session_cookie is not None and not COOKIE_RE.fullmatch(session_cookie):
            raise ValueError('Invalid trusted Busola session binding')
        self.cookie: str | None = session_cookie
        self.token: str | None = None
        self.messages: list[dict[str, str]] = []
        self.closed = False
        self.lock = asyncio.Lock()

    async def bootstrap(self):
        if self.bootstrapped: return
        response=await self.client.get(self.url+'/api/chat'+('?tripId='+self.trip_id if self.trip_id else ''),headers={'Origin':self.url,'Cookie':'busola_session='+self.cookie,'Accept':'application/json'})
        if response.status_code != 200: raise RuntimeError('Busola conversation restore failed')
        data=response.json()
        if data is not None:
            messages=data.get('messages') or data.get('acceptedMessages') or []
            token=data.get('conversationToken')
            if not isinstance(messages,list) or len(messages)>78 or any(not isinstance(m,dict) or m.get('role') not in {'user','assistant'} or not isinstance(m.get('content'),str) for m in messages) or not isinstance(token,str) or not COOKIE_RE.fullmatch(token):
                raise ValueError('Invalid restored Busola conversation')
            self.messages=[{'role':m['role'],'content':m['content']} for m in messages]
            self.token=token
        self.bootstrapped=True

    async def ask(self, text: str) -> str:
        if self.closed or not isinstance(text, str) or not text.strip() or len(text) > 4000:
            raise ValueError('Invalid telephone turn')
        async with self.lock:
            await self.bootstrap()
            proposed = [*self.messages, {'role': 'user', 'content': text.strip()}]
            if len(proposed) > 79:
                raise ValueError('Conversation requires a new session')
            headers = {'Origin': self.url, 'Content-Type': 'application/json', 'Accept': 'application/json'}
            if self.cookie:
                headers['Cookie'] = 'busola_session=' + self.cookie
            body = {'plannerMode': 'guided', 'messages': proposed}
            if self.trip_id: body['tripId']=self.trip_id
            if self.purpose and self.persona_key: body['channelPurpose']=self.purpose
            if self.token:
                body['conversationToken'] = self.token
            raw=json.dumps(body,separators=(',',':'),ensure_ascii=False)
            if self.persona_key:
                stamp=str(int(time.time()*1000)); persona='Cammy Busola Travel Agent'
                signed='busola-persona-v1\n'+stamp+'\n'+persona+'\n'+headers.get('Cookie','')+'\n'+raw
                headers.update({'x-busola-persona':persona,'x-busola-persona-at':stamp,'x-busola-persona-signature':hmac.new(self.persona_key.encode(),signed.encode(),hashlib.sha256).hexdigest()})
            response = await self.client.post(self.url+'/api/chat', headers=headers, content=raw.encode())
            if response.status_code != 200:
                raise RuntimeError('Busola did not accept this turn')
            result = decode_chat(response.content, response.headers.get('content-type', ''))
            cookie = self.cookie
            spoken = result.get('spokenReply') or result['reply']
            if not isinstance(spoken, str) or not spoken.strip():
                raise ValueError('Invalid spoken Busola reply')
            for header in response.headers.get_list('set-cookie'):
                parsed = SimpleCookie(); parsed.load(header)
                if 'busola_session' in parsed:
                    value = parsed['busola_session'].value
                    if not COOKIE_RE.fullmatch(value):
                        raise ValueError('Invalid Busola traveler session')
                    if cookie and value != cookie:
                        raise ValueError('Busola session binding changed unexpectedly')
                    cookie = value
            token = result.get('conversationToken')
            if not cookie or not isinstance(token, str) or not COOKIE_RE.fullmatch(token):
                raise ValueError('Missing accepted Busola session receipt')
            self.cookie = cookie
            self.token = token
            self.messages = [*proposed, {'role': 'assistant', 'content': result['reply']}]
            return spoken

    async def close(self):
        self.closed = True
        self.cookie = self.token = None
        self.messages = []
        if self.owns_client:
            await self.client.aclose()


def _module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError('Existing Cammy speech client unavailable')
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    return module


def load_speech(root: Path):
    """Reuse the shipping Cammy clients, not Cammy's model, persona or brain."""
    speech = _module('busola_cammy_speech_client', root/'phone_migration/speech.py')
    services = _module('busola_cammy_speech_frames', root/'phone_migration/speech_services.py')
    return speech.SpeechClient(), services.LocalWhisperSTT, services.LocalKokoroTTS


async def run_pipecat_call(ws, call_sid, stream_sid, config: PhoneConfig, *, session_cookie: str | None = None, purpose: str = '', trip_id: str | None = None):
    from pipecat.processors.audio.vad_processor import VADProcessor
    from pipecat.audio.vad.silero import SileroVADAnalyzer
    from pipecat.frames.frames import TranscriptionFrame, LLMFullResponseStartFrame, LLMFullResponseEndFrame, LLMTextFrame, TTSSpeakFrame
    from pipecat.processors.frame_processor import FrameProcessor
    from pipecat.pipeline.pipeline import Pipeline
    from pipecat.pipeline.task import PipelineTask, PipelineParams
    from pipecat.pipeline.runner import PipelineRunner
    from pipecat.serializers.twilio import TwilioFrameSerializer
    from pipecat.transports.websocket.fastapi import FastAPIWebsocketTransport, FastAPIWebsocketParams
    if not session_cookie or not config.outbound_token:
        raise ValueError('Trusted traveler and persona binding required')
    speech, STT, TTS = load_speech(config.speech_root)
    conversation = BusolaConversation(config.busola_url, session_cookie=session_cookie, persona_key=config.outbound_token, purpose=purpose, trip_id=trip_id)

    class BusolaReply(FrameProcessor):
        async def process_frame(self, frame, direction):
            await super().process_frame(frame, direction)
            if not isinstance(frame, TranscriptionFrame):
                await self.push_frame(frame, direction); return
            if not frame.text.strip():
                return
            await self.push_frame(LLMFullResponseStartFrame())
            try:
                reply = await conversation.ask(frame.text)
            except Exception:
                # No Cammy model or owner-memory fallback after a Busola failure.
                reply = 'I could not finish that travel request. Please try your last request again.'
            await self.push_frame(LLMTextFrame(reply))
            await self.push_frame(LLMFullResponseEndFrame())

    serializer = TwilioFrameSerializer(stream_sid=stream_sid, params=TwilioFrameSerializer.InputParams(auto_hang_up=False))
    transport = FastAPIWebsocketTransport(websocket=ws, params=FastAPIWebsocketParams(audio_in_enabled=True, audio_out_enabled=True, add_wav_header=False, serializer=serializer))
    task = PipelineTask(Pipeline([transport.input(), VADProcessor(vad_analyzer=SileroVADAnalyzer()), STT(speech), BusolaReply(), TTS(speech), transport.output()]), params=PipelineParams(allow_interruptions=True, audio_in_sample_rate=16000, audio_out_sample_rate=24000), cancel_on_idle_timeout=False)

    @transport.event_handler('on_client_connected')
    async def connected(*args):
        await task.queue_frames([TTSSpeakFrame('Hi, this is Cammy, your Busola travel agent. I’m calling about your travel plans. Is now a good time to talk?')])

    @transport.event_handler('on_client_disconnected')
    async def disconnected(*args):
        await task.cancel()

    try:
        async with asyncio.timeout(config.max_call_seconds):
            await PipelineRunner(handle_sigint=False).run(task)
    finally:
        await conversation.close()


def install_routes(app: FastAPI, config: PhoneConfig, *, run_call=run_pipecat_call, tickets=None, outbound_client=None):
    tickets = tickets or StreamTickets()
    contexts = {}

    @app.get(config.prefix+'/health')
    async def health():
        ready=bool(config.outbound_token and re.fullmatch(r'\+[1-9][0-9]{7,14}',config.from_number))
        return {'ready':ready,'numberConfigured':bool(re.fullmatch(r'\+[1-9][0-9]{7,14}',config.from_number)),'persona':'Cammy Busola Travel Agent'}

    @app.post(config.prefix+'/outbound')
    async def outbound(request: Request):
        # Loopback server-to-server only; never forward this token to a browser.
        if request.client.host not in {'127.0.0.1', '::1', 'testclient'} or not config.outbound_token or not hmac.compare_digest(request.headers.get('authorization', ''), 'Bearer '+config.outbound_token):
            return Response(status_code=403)
        try:
            raw = await request.body()
            if len(raw) > 8192: raise ValueError()
            body = json.loads(raw)
            to = body['to']; cookie = body['sessionCookie']; purpose = body.get('purpose', ''); trip_id=body.get('tripId')
            if trip_id is not None and (not isinstance(trip_id,str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,120}',trip_id)): raise ValueError()
            if to == config.from_number or body.get('origin','busola-sandbox') != 'busola-sandbox' or body.get('persona','Cammy Busola Travel Agent') != 'Cammy Busola Travel Agent' or not isinstance(to,str) or not re.fullmatch(r'\+[1-9][0-9]{7,14}',to) or not COOKIE_RE.fullmatch(cookie) or not isinstance(purpose,str) or len(purpose)>600 or not re.fullmatch(r'\+[1-9][0-9]{7,14}',config.from_number): raise ValueError()
        except (ValueError,TypeError,KeyError):
            return Response(status_code=400)
        now=time.time()
        for key in list(contexts):
            if contexts[key]['expires'] < now: del contexts[key]
        if len(contexts)>=100: return Response(status_code=503)
        context=secrets.token_urlsafe(32)
        row={'cookie':cookie,'purpose':purpose,'tripId':trip_id,'to':to,'expires':now+300,'call':None}
        contexts[context]=row
        client=outbound_client or httpx.AsyncClient(timeout=15,trust_env=False,follow_redirects=False)
        try:
            response=await client.post('https://api.twilio.com/2010-04-01/Accounts/'+config.account_sid+'/Calls.json',auth=(config.account_sid,config.auth_token),data={'To':to,'From':config.from_number,'Url':config.entry_url+'/'+context,'Method':'POST','TimeLimit':str(config.max_call_seconds)})
            if response.status_code!=201: raise RuntimeError()
            sid=response.json().get('sid','')
            if not CALL_RE.fullmatch(sid): raise RuntimeError()
            if row['call'] is not None and row['call'] != sid: raise RuntimeError()
            row['call']=sid
            return {'callSid':sid,'persona':'Cammy Busola Travel Agent','origin':'busola-sandbox','status':'queued'}
        except Exception:
            # Unknown carrier acceptance is never retried automatically.
            return Response(status_code=502)
        finally:
            if outbound_client is None: await client.aclose()


    @app.post(config.prefix+'/entry/{context_id}')
    async def entry(request: Request, context_id: str):
        raw = await request.body()
        if len(raw) > 16384 or request.url.query or 'application/x-www-form-urlencoded' not in request.headers.get('content-type', ''):
            return Response(status_code=403)
        try:
            form = parse_qs(raw.decode(), keep_blank_values=True, strict_parsing=True)
        except (ValueError, UnicodeError):
            return Response(status_code=403)
        if not verified_signature(config.auth_token, config.entry_url+'/'+context_id, request.headers.get('x-twilio-signature', ''), form):
            return Response(status_code=403)
        account = form.get('AccountSid', [''])[0]; call = form.get('CallSid', [''])[0]
        context = contexts.get(context_id)
        if not context or context['expires'] < time.time() or context.get('consumed') or context['to'] != form.get('To',[''])[0] or (context['call'] and context['call'] != call):
            return Response(status_code=403)
        if account != config.account_sid or not CALL_RE.fullmatch(call):
            return Response(status_code=403)
        try:
            ticket = tickets.issue(call, account)
            context['call']=call
            context['consumed']=True
            tickets.rows[ticket]['context']=context
            del contexts[context_id]
        except ValueError:
            return Response(status_code=503)
        root = Element('Response'); connect = SubElement(root, 'Connect'); stream = SubElement(connect, 'Stream', url=config.ws_url)
        SubElement(stream, 'Parameter', name='ticket', value=ticket)
        SubElement(root, 'Hangup')
        return Response(tostring(root, encoding='unicode'), media_type='application/xml')

    @app.websocket(config.prefix+'/ws')
    async def websocket(ws: WebSocket):
        # WSS handshakes are HTTP GETs signed against the configured public URL.
        # Accept documented trailing-slash normalization, never a forwarded host.
        supplied = ws.headers.get('x-twilio-signature', '')
        signed_url = config.origin + config.prefix+'/ws'
        if ws.url.query or not any(verified_signature(config.auth_token, url, supplied) for url in [signed_url, signed_url+'/', config.ws_url, config.ws_url+'/']):
            await ws.close(code=1008); return
        await ws.accept()
        try:
            async with asyncio.timeout(5):
                for _ in range(2):
                    raw = await ws.receive_text()
                    if len(raw) > 16384:
                        raise ValueError('Oversized start')
                    data = json.loads(raw)
                    if data.get('event') == 'start':
                        break
                else:
                    raise ValueError('No start event')
            start = data['start']; call = start['callSid']; stream = start['streamSid']; account = start['accountSid']
            if not CALL_RE.fullmatch(call) or not STREAM_RE.fullmatch(stream):
                raise ValueError('Invalid stream identity')
            binding = tickets.consume(start.get('customParameters', {}).get('ticket', ''), call, account)['context']
        except Exception:
            await ws.close(code=1008); return
        try:
            await run_call(ws, call, stream, config, session_cookie=binding['cookie'], purpose=binding['purpose'],**({'trip_id':binding['tripId']} if binding.get('tripId') else {}))
        finally:
            try:
                await ws.close()
            except Exception:
                pass
    return tickets


def create_app(config: PhoneConfig | None = None, *, run_call=run_pipecat_call):
    if config is None:
        keys = read_transport_secrets()
        config = PhoneConfig(public_origin=os.environ['BUSOLA_PHONE_PUBLIC_ORIGIN'], auth_token=keys.get('TWILIO_AUTH_TOKEN', ''), account_sid=keys.get('TWILIO_ACCOUNT_SID', ''), busola_url=os.environ.get('BUSOLA_PHONE_APP_URL', 'http://127.0.0.1:3221'), prefix=os.environ.get('BUSOLA_PHONE_PREFIX', '/busola/phone'), speech_root=Path(os.environ.get('BUSOLA_PHONE_SPEECH_ROOT', str(DEFAULT_SPEECH_ROOT))), outbound_token=keys.get('ADMIN_TOKEN',''), from_number=keys.get('TWILIO_NUMBER_LOCAL',''))
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    install_routes(app, config, run_call=run_call)
    return app


if __name__ == '__main__':
    import uvicorn
    # This standalone launcher is not a Twilio number configuration or cutover.
    uvicorn.run(create_app(), host='127.0.0.1', port=int(os.environ.get('BUSOLA_PHONE_PORT', '7465')), access_log=False)
