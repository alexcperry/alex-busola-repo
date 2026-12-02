/** Single-host SQLite foundation. Not a PostgreSQL/enterprise tenancy claim. */
import {ClientProfileRepository} from './client-profile-repository.mjs';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';

export class RepositoryError extends Error {
  constructor(message, status = 400, code = 'invalid_request') { super(message); this.name = 'RepositoryError'; this.status = status; this.code = code; }
}
const tokenHash = token => createHash('sha256').update(token).digest('hex');
const opaque = () => randomBytes(32).toString('base64url');
const validToken = token => typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token);
function checkScope(scope) {
  if (!scope || ![scope.tenantId, scope.travelerId].every(x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/.test(x))) throw new RepositoryError('Server traveler scope is required.', 403, 'scope_required');
}
function checkId(value) { if (typeof value !== 'string' || !/^[A-Za-z0-9_.:-]{1,180}$/.test(value)) throw new RepositoryError('Invalid record identifier.'); }
function encoded(value) { const text = JSON.stringify(value); if (!text || Buffer.byteLength(text) > 1024 * 1024) throw new RepositoryError('Stored record exceeds the size limit.', 413); return text; }
const document = row => row ? { version: Number(row.version), createdAt: row.created_at, updatedAt: row.updated_at, value: JSON.parse(row.payload) } : null;

export class TravelerRepository {
  constructor(filename, { now = () => Date.now() } = {}) {
    this.now = now;
    if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(filename);
    if (filename !== ':memory:') chmodSync(filename, 0o600);
    this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS traveler_sessions (
        token_hash TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, traveler_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS traveler_documents (
        tenant_id TEXT NOT NULL, traveler_id TEXT NOT NULL, kind TEXT NOT NULL, record_id TEXT NOT NULL,
        version INTEGER NOT NULL CHECK(version > 0), payload TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY(tenant_id,traveler_id,kind,record_id));
      CREATE TABLE IF NOT EXISTS traveler_versions (
        tenant_id TEXT NOT NULL, traveler_id TEXT NOT NULL, kind TEXT NOT NULL, record_id TEXT NOT NULL,
        version INTEGER NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL,
        PRIMARY KEY(tenant_id,traveler_id,kind,record_id,version),
        FOREIGN KEY(tenant_id,traveler_id,kind,record_id) REFERENCES traveler_documents ON DELETE CASCADE);
      CREATE TRIGGER IF NOT EXISTS traveler_versions_no_update BEFORE UPDATE ON traveler_versions
        BEGIN SELECT RAISE(ABORT,'Historical versions are immutable'); END;
      CREATE TABLE IF NOT EXISTS traveler_shares (
        token_hash TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, traveler_id TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'trip' CHECK(kind='trip'), record_id TEXT NOT NULL,
        snapshot TEXT NOT NULL, expires_at INTEGER NOT NULL, revoked_at TEXT,
        FOREIGN KEY(tenant_id,traveler_id,kind,record_id) REFERENCES traveler_documents ON DELETE CASCADE);`);
  }
  clientProfiles() { return this.clientProfileProjection ??= new ClientProfileRepository(this.db,{now:this.now}); }
  close() { this.db.close(); }
  transaction(fn) {
    const depth=this.transactionDepth??0,name='traveler_write_'+depth;
    this.db.exec(depth?'SAVEPOINT '+name:'BEGIN IMMEDIATE');this.transactionDepth=depth+1;
    try { const value=fn();this.db.exec(depth?'RELEASE '+name:'COMMIT');return value; }
    catch(error){if(depth){this.db.exec('ROLLBACK TO '+name);this.db.exec('RELEASE '+name);}else this.db.exec('ROLLBACK');throw error;}
    finally{this.transactionDepth=depth;}
  }
  session(token, tenantId = 'busola-sandbox') {
    checkScope({ tenantId, travelerId: 'validation' });
    if (validToken(token)) {
      const row = this.db.prepare('SELECT traveler_id,expires_at FROM traveler_sessions WHERE token_hash=? AND tenant_id=? AND expires_at>?').get(tokenHash(token), tenantId, this.now());
      if (row) return { scope: { tenantId, travelerId: row.traveler_id }, token, expiresAt: Number(row.expires_at), created: false };
    }
    const next = opaque(), travelerId = randomUUID(), expiresAt = this.now() + 30 * 86400000;
    this.db.prepare('INSERT INTO traveler_sessions VALUES(?,?,?,?,?)').run(tokenHash(next), tenantId, travelerId, expiresAt, new Date(this.now()).toISOString());
    return { scope: { tenantId, travelerId }, token: next, expiresAt, created: true };
  }
  read(scope, kind, id) {
    checkScope(scope); checkId(kind); checkId(id);
    return document(this.db.prepare('SELECT * FROM traveler_documents WHERE tenant_id=? AND traveler_id=? AND kind=? AND record_id=?').get(scope.tenantId, scope.travelerId, kind, id));
  }
  list(scope, kind) {
    checkScope(scope); checkId(kind);
    return this.db.prepare('SELECT * FROM traveler_documents WHERE tenant_id=? AND traveler_id=? AND kind=? ORDER BY updated_at,record_id').all(scope.tenantId, scope.travelerId, kind).map(row => ({ id: row.record_id, ...document(row) }));
  }
  write(scope, kind, id, value, expectedVersion) {
    checkScope(scope); checkId(kind); checkId(id);
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) throw new RepositoryError('An expectedVersion is required.', 428, 'expected_version_required');
    const payload = encoded(value);
    return this.transaction(() => {
      const current = this.read(scope, kind, id);
      if ((current?.version ?? 0) !== expectedVersion) throw new RepositoryError('This record changed. Reload before editing.', 409, 'version_conflict');
      const version = expectedVersion + 1, timestamp = new Date(this.now()).toISOString();
      if (current) this.db.prepare('UPDATE traveler_documents SET version=?,payload=?,updated_at=? WHERE tenant_id=? AND traveler_id=? AND kind=? AND record_id=? AND version=?').run(version, payload, timestamp, scope.tenantId, scope.travelerId, kind, id, expectedVersion);
      else this.db.prepare('INSERT INTO traveler_documents VALUES(?,?,?,?,?,?,?,?)').run(scope.tenantId, scope.travelerId, kind, id, version, payload, timestamp, timestamp);
      // Trip revisions are immutable. Profile/conversation history is deliberately not retained.
      if (kind === 'trip') this.db.prepare('INSERT INTO traveler_versions VALUES(?,?,?,?,?,?,?)').run(scope.tenantId, scope.travelerId, kind, id, version, payload, timestamp);
      return { version, createdAt: current?.createdAt ?? timestamp, updatedAt: timestamp, value: JSON.parse(payload) };
    });
  }
  versions(scope, kind, id) {
    checkScope(scope); checkId(kind); checkId(id);
    return this.db.prepare('SELECT version,payload,created_at FROM traveler_versions WHERE tenant_id=? AND traveler_id=? AND kind=? AND record_id=? ORDER BY version').all(scope.tenantId, scope.travelerId, kind, id).map(row => ({ version: Number(row.version), createdAt: row.created_at, value: JSON.parse(row.payload) }));
  }
  erase(scope, kind, id, expectedVersion) {
    return this.transaction(() => {
      const current = this.read(scope, kind, id);
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) throw new RepositoryError('An expectedVersion is required.', 428);
      if ((current?.version ?? 0) !== expectedVersion) throw new RepositoryError('This record changed. Reload before deleting.', 409, 'version_conflict');
      return Number(this.db.prepare('DELETE FROM traveler_documents WHERE tenant_id=? AND traveler_id=? AND kind=? AND record_id=?').run(scope.tenantId, scope.travelerId, kind, id).changes) > 0;
    });
  }
  eraseMemory(scope, expectedVersion, blank) {
    const payload = encoded(blank);
    return this.transaction(() => {
      const current = this.read(scope, 'profile', 'profile');
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) throw new RepositoryError('An expectedVersion is required.', 428);
      if ((current?.version ?? 0) !== expectedVersion) throw new RepositoryError('This profile changed. Reload before deleting.', 409, 'version_conflict');
      const timestamp = new Date(this.now()).toISOString(), version = expectedVersion + 1;
      if (current) this.db.prepare("UPDATE traveler_documents SET payload=?,version=?,updated_at=? WHERE tenant_id=? AND traveler_id=? AND kind='profile' AND record_id='profile'").run(payload, version, timestamp, scope.tenantId, scope.travelerId);
      else this.db.prepare('INSERT INTO traveler_documents VALUES(?,?,?,?,?,?,?,?)').run(scope.tenantId, scope.travelerId, 'profile', 'profile', version, payload, timestamp, timestamp);
      this.clientProfiles().erase(scope);
      this.db.prepare("DELETE FROM traveler_documents WHERE tenant_id=? AND traveler_id=? AND kind='conversation'").run(scope.tenantId, scope.travelerId);
      this.db.prepare("DELETE FROM traveler_versions WHERE tenant_id=? AND traveler_id=? AND kind='profile'").run(scope.tenantId, scope.travelerId);
      return { value: JSON.parse(payload), version };
    });
  }
  share(scope, tripId, expectedVersion, snapshotFor, expiresInSeconds = 86400) {
    if (!Number.isSafeInteger(expiresInSeconds) || expiresInSeconds < 60 || expiresInSeconds > 7 * 86400) throw new RepositoryError('Share expiry must be between one minute and seven days.');
    return this.transaction(() => {
      const trip = this.read(scope, 'trip', tripId);
      if (!trip) throw new RepositoryError('No such trip.', 404);
      if (trip.version !== expectedVersion) throw new RepositoryError('This trip changed. Reload before sharing.', 409, 'version_conflict');
      const token = opaque(), expiresAt = this.now() + expiresInSeconds * 1000;
      this.db.prepare('INSERT INTO traveler_shares(token_hash,tenant_id,traveler_id,record_id,snapshot,expires_at) VALUES(?,?,?,?,?,?)').run(tokenHash(token), scope.tenantId, scope.travelerId, tripId, encoded(snapshotFor(trip.value)), expiresAt);
      return { shareToken: token, expiresAt: new Date(expiresAt).toISOString(), sharePath: `/?sharedTrip=${token}` };
    });
  }
  shared(token, tenantId) {
    if (!validToken(token)) return null;
    const row = this.db.prepare('SELECT snapshot FROM traveler_shares WHERE token_hash=? AND tenant_id=? AND revoked_at IS NULL AND expires_at>?').get(tokenHash(token), tenantId, this.now());
    return row ? JSON.parse(row.snapshot) : null;
  }
  revokeShare(scope, tripId, token, expectedVersion) {
    if (!validToken(token)) throw new RepositoryError('Invalid share token.');
    return this.transaction(() => {
      const trip = this.read(scope, 'trip', tripId);
      if (!trip) throw new RepositoryError('No such trip.', 404);
      if (trip.version !== expectedVersion) throw new RepositoryError('This trip changed. Reload before revoking.', 409, 'version_conflict');
      return Number(this.db.prepare('UPDATE traveler_shares SET revoked_at=? WHERE token_hash=? AND tenant_id=? AND traveler_id=? AND record_id=?').run(new Date(this.now()).toISOString(), tokenHash(token), scope.tenantId, scope.travelerId, tripId).changes) > 0;
    });
  }
}
