import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { syncBuiltinESMExports } from 'node:module';

// Fail at the transport boundary if an offline test accidentally uses a real
// service. Test fixtures may replace fetch; they still cannot open a socket.
const deny = () => { throw new Error('Network access is forbidden in the Busola offline test gate.'); };
globalThis.fetch = deny;
globalThis.WebSocket = class { constructor() { deny(); } };
http.request = http.get = https.request = https.get = deny;
net.connect = net.createConnection = net.Socket.prototype.connect = deny;
tls.connect = deny;
syncBuiltinESMExports();
