import Peer from 'peerjs';

const PEER_PREFIX = 'robowar-mr-room-';
const DEFAULT_ROSTER = ['scout', 'gunner', 'sniper', 'grenadier', 'scout'];

/**
 * Lightweight zero-server 2-to-3 headset WebRTC multiplayer manager (PeerJS).
 * Host (slot 0) accepts up to 2 guests (slots 1 and 2) using one shared 4-digit room code.
 */
export class NetplayManager {
  constructor({ onStateChange = null, onMessage = null } = {}) {
    this.onStateChange = onStateChange;
    this.onMessage = onMessage;

    this.peer = null;
    this.hostConn = null;          // Guest -> Host connection
    this.guestConns = new Map();   // Host: slot (1|2) -> DataConnection
    this.guestRosters = new Map(); // Host: slot (1|2) -> squad class array
    this.connectedTeams = [0];     // Connected slot indices ([0], [0,1], [0,1,2], etc.)
    this.role = 'offline';         // 'offline' | 'host' | 'guest'
    this.state = 'idle';           // 'idle' | 'hosting' | 'joining' | 'connected' | 'error'
    this.roomCode = '';
    this.localTeam = 0;            // Slot index: 0 for Host, 1 or 2 for Guests
    this.statusText = 'OFFLINE (SOLO / PASS & PLAY)';
    this._seq = 0;
  }

  _emitState() {
    this.onStateChange?.(this.getSnapshot());
  }

  getSnapshot() {
    const connected = this.isConnected();
    const rostersObj = {};
    for (const [slot, r] of this.guestRosters.entries()) {
      rostersObj[slot] = [...r];
    }
    const sortedTeams = [...this.connectedTeams].sort((a, b) => a - b);
    return {
      role: this.role,
      state: this.state,
      roomCode: this.roomCode,
      localTeam: this.localTeam,
      statusText: this.statusText,
      connected,
      playerCount: connected ? sortedTeams.length : 1,
      connectedTeams: sortedTeams,
      guestRosters: rostersObj,
    };
  }

  isConnected() {
    if (this.role === 'host') {
      for (const c of this.guestConns.values()) {
        if (c && c.open) return true;
      }
      return false;
    }
    if (this.role === 'guest') {
      return this.state === 'connected' && Boolean(this.hostConn && this.hostConn.open);
    }
    return false;
  }

  _cleanupSocket() {
    if (this.hostConn) {
      try { this.hostConn.close(); } catch {}
      this.hostConn = null;
    }
    for (const c of this.guestConns.values()) {
      try { c.close(); } catch {}
    }
    this.guestConns.clear();
    this.guestRosters.clear();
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
    this.connectedTeams = [0];
    this.statusText = 'OFFLINE (SOLO / PASS & PLAY)';
    if (!silent) this._emitState();
  }

  _refreshHostLobby() {
    const slots = [0];
    for (const [slot, c] of this.guestConns.entries()) {
      if (c && c.open) slots.push(slot);
    }
    slots.sort((a, b) => a - b);
    this.connectedTeams = slots;

    if (slots.length <= 1) {
      this.state = 'hosting';
      this.statusText = `ROOM ${this.roomCode} · TELL P2/P3 CODE`;
    } else {
      this.state = 'connected';
      this.statusText = `ROOM ${this.roomCode} · ${slots.length} PLAYERS READY`;
    }

    const rostersObj = {};
    for (const slot of slots) {
      if (slot > 0) {
        rostersObj[slot] = [...(this.guestRosters.get(slot) || DEFAULT_ROSTER)];
      }
    }

    const lobbyMsg = {
      type: 'lobby_update',
      roomCode: this.roomCode,
      connectedTeams: slots,
      playerCount: slots.length,
      statusText: this.statusText,
      guestRosters: rostersObj,
    };
    this.send(lobbyMsg);
    this._emitState();
  }

  _bindHostGuest(conn, slot, seq) {
    this.guestConns.set(slot, conn);
    if (!this.guestRosters.has(slot)) {
      this.guestRosters.set(slot, [...DEFAULT_ROSTER]);
    }

    const onOpen = () => {
      if (seq !== this._seq) return;
      try {
        conn.send({ type: 'welcome', localTeam: slot, roomCode: this.roomCode });
      } catch {}
      this._refreshHostLobby();
    };
    if (conn.open) onOpen();
    conn.on('open', onOpen);

    conn.on('data', (msg) => {
      if (seq !== this._seq || !msg || typeof msg !== 'object') return;
      if (msg.type === 'guest_squad' && Array.isArray(msg.roster) && msg.roster.length > 0) {
        this.guestRosters.set(slot, [...msg.roster]);
        this._refreshHostLobby();
      }
      this.onMessage?.({ ...msg, fromSlot: slot });
    });

    conn.on('close', () => {
      if (seq !== this._seq) return;
      if (this.guestConns.get(slot) === conn) {
        this.guestConns.delete(slot);
        this.guestRosters.delete(slot);
      }
      this._refreshHostLobby();
      this.onMessage?.({ type: 'peer_disconnected', team: slot });
    });

    conn.on('error', () => {
      if (seq !== this._seq) return;
      if (this.guestConns.get(slot) === conn) {
        this.guestConns.delete(slot);
        this.guestRosters.delete(slot);
      }
      this._refreshHostLobby();
    });
  }

  _bindGuestHost(conn, seq) {
    this.hostConn = conn;
    const onOpen = () => {
      if (seq !== this._seq) return;
      this.state = 'connected';
      this.statusText = `JOINED ROOM ${this.roomCode} · SYNCING...`;
      this._emitState();
    };
    if (conn.open) onOpen();
    conn.on('open', onOpen);

    conn.on('data', (msg) => {
      if (seq !== this._seq || !msg || typeof msg !== 'object') return;
      if (msg.type === 'room_full') {
        this.state = 'error';
        this.statusText = 'ROOM FULL (MAX 3 PLAYERS)';
        this._cleanupSocket();
        this._emitState();
        return;
      }
      if (msg.type === 'welcome') {
        this.localTeam = msg.localTeam ?? 1;
        this.state = 'connected';
        this.statusText = `JOINED ROOM ${this.roomCode} AS P${this.localTeam + 1}`;
        this._emitState();
      } else if (msg.type === 'lobby_update') {
        this.connectedTeams = Array.isArray(msg.connectedTeams) ? [...msg.connectedTeams] : [0, this.localTeam];
        this.guestRosters.clear();
        if (msg.guestRosters) {
          for (const [k, v] of Object.entries(msg.guestRosters)) {
            this.guestRosters.set(Number(k), [...v]);
          }
        }
        this.statusText = `ROOM ${this.roomCode} (${this.connectedTeams.length}P) · YOU ARE P${this.localTeam + 1}`;
        this._emitState();
      }
      this.onMessage?.(msg);
    });

    conn.on('close', () => {
      if (seq !== this._seq) return;
      this.hostConn = null;
      if (this.state !== 'error') {
        this.state = 'error';
        this.statusText = 'DISCONNECTED FROM HOST';
      }
      this._emitState();
      this.onMessage?.({ type: 'peer_disconnected', team: 0 });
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
    this.connectedTeams = [0];
    this.statusText = `CREATING ROOM ${code}...`;
    this._emitState();

    const peer = new Peer(`${PEER_PREFIX}${code}`, { debug: 0 });
    this.peer = peer;

    peer.on('open', () => {
      if (seq !== this._seq) return;
      this.statusText = `ROOM ${code} · TELL P2/P3 CODE`;
      this._emitState();
    });

    peer.on('connection', (conn) => {
      if (seq !== this._seq) {
        try { conn.close(); } catch {}
        return;
      }
      let freeSlot = null;
      for (const candidate of [1, 2]) {
        const existing = this.guestConns.get(candidate);
        if (!existing || !existing.open) {
          freeSlot = candidate;
          break;
        }
      }
      if (freeSlot == null) {
        const reject = () => {
          try { conn.send({ type: 'room_full' }); } catch {}
          setTimeout(() => { try { conn.close(); } catch {} }, 150);
        };
        if (conn.open) reject();
        else conn.on('open', reject);
        return;
      }
      this._bindHostGuest(conn, freeSlot, seq);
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
    this.connectedTeams = [0];
    this.statusText = `JOINING ROOM ${code}...`;
    this._emitState();

    const peer = new Peer({ debug: 0 });
    this.peer = peer;

    peer.on('open', () => {
      if (seq !== this._seq) return;
      const conn = peer.connect(`${PEER_PREFIX}${code}`, { reliable: true });
      this._bindGuestHost(conn, seq);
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
    if (this.role === 'host') {
      let sent = false;
      for (const c of this.guestConns.values()) {
        if (c && c.open) {
          try { c.send(msg); sent = true; } catch {}
        }
      }
      return sent;
    }
    if (this.role === 'guest' && this.hostConn && this.hostConn.open) {
      try {
        this.hostConn.send(msg);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
}
