import Peer from 'peerjs';

const PEER_PREFIX = 'robowar-mr-room-';

/**
 * Lightweight zero-server 2-headset WebRTC multiplayer manager (PeerJS).
 * One headset hosts a 4-digit room code; the second headset joins with that code.
 * Both headsets exchange match setup, turn orders, and turn-advance signals directly over WebRTC.
 */
export class NetplayManager {
  constructor({ onStateChange = null, onMessage = null } = {}) {
    this.onStateChange = onStateChange;
    this.onMessage = onMessage;

    this.peer = null;
    this.conn = null;
    this.role = 'offline'; // 'offline' | 'host' | 'guest'
    this.state = 'idle';   // 'idle' | 'hosting' | 'joining' | 'connected' | 'error'
    this.roomCode = '';
    this.localTeam = 0;
    this.statusText = 'OFFLINE (SOLO / PASS & PLAY)';
    this.remoteRoster = ['scout', 'gunner', 'sniper', 'grenadier', 'scout'];
    this._seq = 0;
  }

  _emitState() {
    this.onStateChange?.(this.getSnapshot());
  }

  getSnapshot() {
    return {
      role: this.role,
      state: this.state,
      roomCode: this.roomCode,
      localTeam: this.localTeam,
      statusText: this.statusText,
      connected: this.isConnected(),
      remoteRoster: [...this.remoteRoster],
    };
  }

  isConnected() {
    return this.state === 'connected' && Boolean(this.conn && this.conn.open);
  }

  _cleanupSocket() {
    if (this.conn) {
      try { this.conn.close(); } catch {}
      this.conn = null;
    }
    if (this.peer) {
      try { this.peer.destroy(); } catch {}
      this.peer = null;
    }
  }

  disconnect(silent = false) {
    this._seq++;
    this._cleanupSocket();
    this.role = 'offline';
    this.state = 'idle';
    this.roomCode = '';
    this.localTeam = 0;
    this.statusText = 'OFFLINE (SOLO / PASS & PLAY)';
    if (!silent) this._emitState();
  }

  _bindConn(conn, seq) {
    this.conn = conn;
    const onOpen = () => {
      if (seq !== this._seq) return;
      this.state = 'connected';
      this.statusText = this.role === 'host'
        ? `ROOM ${this.roomCode} · P2 CONNECTED`
        : `JOINED ROOM ${this.roomCode}`;
      this._emitState();
    };
    if (conn.open) onOpen();
    conn.on('open', onOpen);

    conn.on('data', (msg) => {
      if (seq !== this._seq || !msg || typeof msg !== 'object') return;
      if (msg.type === 'guest_squad' && Array.isArray(msg.roster) && msg.roster.length > 0) {
        this.remoteRoster = [...msg.roster];
        this._emitState();
      }
      this.onMessage?.(msg);
    });

    conn.on('close', () => {
      if (seq !== this._seq) return;
      this.conn = null;
      if (this.role === 'host') {
        this.state = 'hosting';
        this.statusText = `P2 LEFT · WAITING IN ROOM ${this.roomCode}`;
      } else {
        this.state = 'error';
        this.statusText = 'DISCONNECTED FROM HOST';
      }
      this._emitState();
      this.onMessage?.({ type: 'peer_disconnected' });
    });

    conn.on('error', (err) => {
      if (seq !== this._seq) return;
      this.state = 'error';
      this.statusText = `LINK ERROR: ${(err?.message || 'FAILED').slice(0, 26)}`;
      this._emitState();
    });
  }

  hostRoom() {
    this._cleanupSocket();
    const seq = ++this._seq;
    const code = String(Math.floor(1000 + Math.random() * 9000));
    this.role = 'host';
    this.state = 'hosting';
    this.roomCode = code;
    this.localTeam = 0;
    this.statusText = `CREATING ROOM ${code}...`;
    this._emitState();

    const peer = new Peer(`${PEER_PREFIX}${code}`, { debug: 0 });
    this.peer = peer;

    peer.on('open', () => {
      if (seq !== this._seq) return;
      this.statusText = `ROOM ${code} · TELL P2 CODE`;
      this._emitState();
    });

    peer.on('connection', (conn) => {
      if (seq !== this._seq) {
        try { conn.close(); } catch {}
        return;
      }
      if (this.conn && this.conn !== conn) {
        try { this.conn.close(); } catch {}
      }
      this._bindConn(conn, seq);
    });

    peer.on('error', (err) => {
      if (seq !== this._seq) return;
      if (err?.type === 'unavailable-id') {
        this.hostRoom();
        return;
      }
      this.state = 'error';
      this.statusText = `HOST ERROR: ${(err?.type || err?.message || 'RETRY').toUpperCase()}`;
      this._emitState();
    });
  }

  joinRoom(rawCode) {
    const code = String(rawCode || '').replace(/\D/g, '').slice(0, 4);
    if (code.length !== 4) {
      this.state = 'error';
      this.statusText = 'ENTER 4-DIGIT ROOM CODE';
      this._emitState();
      return;
    }

    this._cleanupSocket();
    const seq = ++this._seq;
    this.role = 'guest';
    this.state = 'joining';
    this.roomCode = code;
    this.localTeam = 1;
    this.statusText = `JOINING ROOM ${code}...`;
    this._emitState();

    const peer = new Peer({ debug: 0 });
    this.peer = peer;

    peer.on('open', () => {
      if (seq !== this._seq) return;
      const conn = peer.connect(`${PEER_PREFIX}${code}`, { reliable: true });
      this._bindConn(conn, seq);
    });

    peer.on('error', (err) => {
      if (seq !== this._seq) return;
      this.state = 'error';
      const kind = err?.type === 'peer-unavailable' ? `ROOM ${code} NOT FOUND` : (err?.type || 'JOIN FAILED').toUpperCase();
      this.statusText = kind;
      this._emitState();
    });
  }

  send(msg) {
    if (!this.isConnected()) return false;
    try {
      this.conn.send(msg);
      return true;
    } catch {
      return false;
    }
  }
}
