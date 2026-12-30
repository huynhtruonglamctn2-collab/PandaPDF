/**
 * PandaPDF Direct P2P File & Notebook Transfer Engine (WebRTC RTCDataChannel)
 *
 * - Zero login, zero paid server, files go DIRECTLY peer-to-peer between phone & PC!
 * - Uses ephemeral 6-digit pairing code + standard HTTPS signaling (ntfy.sh port 443 SSE/POST)
 *   so it passes through Wi-Fi & mobile networks cleanly from static GitHub Pages.
 * - Supports bidirectional multi-file transfer (PDFs, CollaNote Notebooks, images/any file)
 *   with 32KB binary chunking and WebRTC backpressure flow control.
 */

export type P2PConnectionState =
  | 'idle'
  | 'creating'
  | 'waiting-peer'
  | 'connecting'
  | 'connected'
  | 'closed'
  | 'error';

export type P2PPayloadKind = 'pdf' | 'notebook' | 'file';

export interface P2PTransferItemMeta {
  id: string;
  kind: P2PPayloadKind;
  name: string;
  mimeType: string;
  sizeBytes: number;
  pageCount?: number;
}

export interface P2PTransferProgress {
  item: P2PTransferItemMeta;
  direction: 'send' | 'receive';
  transferredBytes: number;
  percent: number;
  speedBps: number;
  status: 'transferring' | 'done' | 'error';
  blob?: Blob;
}

interface SignalingEnvelope {
  type: 'offer' | 'answer' | 'bye';
  senderId: string;
  sdp?: string;
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
};

const CHUNK_SIZE = 32 * 1024; // 32KB safe cross-browser DataChannel chunk (Chrome/Safari/iOS)
const HIGH_WATER_MARK = 1024 * 1024; // Pause sending above 1MB buffered
const LOW_WATER_MARK = 256 * 1024; // Resume at 256KB

export function generateSixDigitCode(): string {
  const arr = new Uint32Array(1);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(arr);
    return String(100000 + (arr[0] % 900000));
  }
  return String(Math.floor(100000 + Math.random() * 900000));
}

export function normalizeRoomCode(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 6);
}

/**
 * Derives an obfuscated ephemeral ntfy topic name tied to the current UTC day + 6-digit code
 * so no random user stumbles across an active room.
 */
function buildSignalingTopic(code: string): string {
  const d = new Date();
  const dayTag = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(
    d.getUTCDate()
  ).padStart(2, '0')}`;
  // Simple FNV-1a mix so the 6-digit code isn't exposed verbatim in public topic space
  const seed = `PandaPDF-P2P-Room-${dayTag}-${code}-v1`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < seed.length; i++) {
    h1 ^= seed.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= seed.charCodeAt(seed.length - 1 - i);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `pandapdf-p2p-${h1.toString(36)}-${h2.toString(36)}`;
}

async function postSignal(topic: string, msg: SignalingEnvelope): Promise<void> {
  const res = await fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify(msg),
  });
  if (!res.ok) {
    throw new Error(`Signaling HTTP ${res.status}`);
  }
}

/**
 * Waits for ICE candidates to finish gathering (or up to timeoutMs so connection stays snappy).
 */
function waitForIceGathering(pc: RTCPeerConnection, timeoutMs = 2200): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', onState);
      resolve();
    };
    const onState = () => {
      if (pc.iceGatheringState === 'complete') finish();
    };
    const timer = window.setTimeout(finish, timeoutMs);
    pc.addEventListener('icegatheringstatechange', onState);
  });
}

export interface P2PSessionCallbacks {
  onStateChange: (state: P2PConnectionState, detail?: string) => void;
  onTransferProgress: (progress: P2PTransferProgress) => void;
  onReceiveComplete: (item: P2PTransferItemMeta, blob: Blob) => void;
}

export class PandaP2PSession {
  readonly code: string;
  readonly role: 'host' | 'guest';
  private readonly topic: string;
  private readonly peerId: string;
  private readonly callbacks: P2PSessionCallbacks;

  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private eventSource: EventSource | null = null;
  private closed = false;
  private remoteDescApplied = false;
  private sendQueue: Promise<void> = Promise.resolve();

  // Incoming binary assembly state
  private incomingMeta: P2PTransferItemMeta | null = null;
  private incomingChunks: ArrayBuffer[] = [];
  private incomingBytes = 0;
  private incomingStartTime = 0;

  constructor(code: string, role: 'host' | 'guest', callbacks: P2PSessionCallbacks) {
    this.code = normalizeRoomCode(code);
    this.role = role;
    this.topic = buildSignalingTopic(this.code);
    this.peerId = `${role}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    this.callbacks = callbacks;
  }

  async start(): Promise<void> {
    if (this.closed) return;
    if (typeof RTCPeerConnection === 'undefined') {
      this.callbacks.onStateChange('error', 'Trình duyệt này không hỗ trợ kết nối ngang hàng WebRTC.');
      return;
    }

    try {
      this.callbacks.onStateChange(this.role === 'host' ? 'creating' : 'connecting');
      const pc = new RTCPeerConnection(RTC_CONFIG);
      this.pc = pc;

      pc.onconnectionstatechange = () => {
        if (this.closed) return;
        if (pc.connectionState === 'connected') {
          this.callbacks.onStateChange('connected', 'Đã kết nối trực tiếp P2P — sẵn sàng gửi & nhận!');
        } else if (pc.connectionState === 'failed') {
          this.callbacks.onStateChange(
            'error',
            'Không thể kết nối trực tiếp giữa 2 thiết bị (có thể do tường lửa mạng). Hãy thử đưa cả 2 máy vào cùng Wi-Fi rồi tạo mã mới.'
          );
        } else if (pc.connectionState === 'disconnected' || pc.connectionState === 'closed') {
          this.callbacks.onStateChange('closed', 'Thiết bị kia đã ngắt kết nối.');
        }
      };

      if (this.role === 'host') {
        const dc = pc.createDataChannel('pandapdf-p2p', { ordered: true });
        this.attachDataChannel(dc);

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await waitForIceGathering(pc, 2200);

        const localSdp = pc.localDescription?.sdp;
        if (!localSdp) throw new Error('Không tạo được gói kết nối WebRTC');

        // Listen for guest's Answer BEFORE posting Offer
        this.openSignalingStream('since=now');
        await postSignal(this.topic, {
          type: 'offer',
          senderId: this.peerId,
          sdp: localSdp,
        });
        if (!this.closed) {
          this.callbacks.onStateChange(
            'waiting-peer',
            'Đang chờ máy kia quét mã QR hoặc nhập mã 6 số...'
          );
        }
      } else {
        pc.ondatachannel = (ev) => {
          this.attachDataChannel(ev.channel);
        };
        // Fetch offers posted in the last 5 minutes so guest can join immediately after scanning QR
        this.openSignalingStream('since=5m');
      }
    } catch {
      if (!this.closed) {
        this.callbacks.onStateChange(
          'error',
          'Không thể khởi tạo phiên kết nối. Hãy kiểm tra kết nối mạng Internet rồi thử lại.'
        );
      }
    }
  }

  private openSignalingStream(sinceParam: string): void {
    if (this.closed) return;
    const sseUrl = `https://ntfy.sh/${encodeURIComponent(this.topic)}/sse?${sinceParam}`;
    const es = new EventSource(sseUrl);
    this.eventSource = es;

    es.onmessage = async (ev) => {
      if (this.closed || !this.pc) return;
      try {
        const wrapper = JSON.parse(ev.data) as { event?: string; message?: string };
        if (wrapper.event && wrapper.event !== 'message') return;
        if (!wrapper.message) return;
        const payload = JSON.parse(wrapper.message) as SignalingEnvelope;
        if (!payload || payload.senderId === this.peerId) return;

        if (this.role === 'guest' && payload.type === 'offer' && payload.sdp && !this.remoteDescApplied) {
          this.remoteDescApplied = true;
          this.callbacks.onStateChange('connecting', 'Đã tìm thấy thiết bị gửi — đang ghép nối...');
          await this.pc.setRemoteDescription({ type: 'offer', sdp: payload.sdp });
          const answer = await this.pc.createAnswer();
          await this.pc.setLocalDescription(answer);
          await waitForIceGathering(this.pc, 2200);
          const ansSdp = this.pc.localDescription?.sdp;
          if (ansSdp) {
            await postSignal(this.topic, {
              type: 'answer',
              senderId: this.peerId,
              sdp: ansSdp,
            });
          }
        } else if (
          this.role === 'host' &&
          payload.type === 'answer' &&
          payload.sdp &&
          !this.remoteDescApplied
        ) {
          this.remoteDescApplied = true;
          this.callbacks.onStateChange('connecting', 'Máy kia đã quét mã — đang thiết lập đường truyền...');
          await this.pc.setRemoteDescription({ type: 'answer', sdp: payload.sdp });
        }
      } catch {
        // Ignore malformed non-signaling frames cleanly
      }
    };

    es.onerror = () => {
      // EventSource automatically retries on transient drops; ignore once connected
      if (this.dc?.readyState === 'open') {
        es.close();
      }
    };
  }

  private attachDataChannel(dc: RTCDataChannel): void {
    this.dc = dc;
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = LOW_WATER_MARK;

    dc.onopen = () => {
      if (this.closed) return;
      // Close signaling SSE cleanly once direct P2P channel is established
      this.eventSource?.close();
      this.eventSource = null;
      this.callbacks.onStateChange('connected', 'Đã kết nối trực tiếp P2P — sẵn sàng gửi & nhận!');
    };

    dc.onclose = () => {
      if (!this.closed) {
        this.callbacks.onStateChange('closed', 'Phiên truyền tệp đã đóng.');
      }
    };

    dc.onerror = () => {
      if (!this.closed) {
        this.callbacks.onStateChange('error', 'Đường truyền ngang hàng bị gián đoạn.');
      }
    };

    dc.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        this.handleControlMessage(ev.data);
      } else if (ev.data instanceof ArrayBuffer) {
        this.handleBinaryChunk(ev.data);
      } else if (ev.data instanceof Blob) {
        ev.data.arrayBuffer().then((buf) => this.handleBinaryChunk(buf));
      }
    };
  }

  private handleControlMessage(raw: string): void {
    try {
      const msg = JSON.parse(raw) as
        | { type: 'meta'; item: P2PTransferItemMeta }
        | { type: 'eof'; id: string };
      if (msg.type === 'meta' && msg.item) {
        this.incomingMeta = msg.item;
        this.incomingChunks = [];
        this.incomingBytes = 0;
        this.incomingStartTime = performance.now();
        this.callbacks.onTransferProgress({
          item: msg.item,
          direction: 'receive',
          transferredBytes: 0,
          percent: 0,
          speedBps: 0,
          status: 'transferring',
        });
      } else if (msg.type === 'eof' && this.incomingMeta && this.incomingMeta.id === msg.id) {
        const meta = this.incomingMeta;
        const blob = new Blob(this.incomingChunks, {
          type: meta.mimeType || 'application/octet-stream',
        });
        const elapsedSec = Math.max(0.05, (performance.now() - this.incomingStartTime) / 1000);
        this.callbacks.onTransferProgress({
          item: meta,
          direction: 'receive',
          transferredBytes: blob.size,
          percent: 100,
          speedBps: blob.size / elapsedSec,
          status: 'done',
          blob,
        });
        this.callbacks.onReceiveComplete(meta, blob);
        this.incomingMeta = null;
        this.incomingChunks = [];
        this.incomingBytes = 0;
      }
    } catch {
      // Ignore invalid control packets
    }
  }

  private handleBinaryChunk(chunk: ArrayBuffer): void {
    if (!this.incomingMeta) return;
    this.incomingChunks.push(chunk);
    this.incomingBytes += chunk.byteLength;
    const elapsedSec = Math.max(0.05, (performance.now() - this.incomingStartTime) / 1000);
    const total = Math.max(1, this.incomingMeta.sizeBytes);
    const pct = Math.min(99, Math.round((this.incomingBytes / total) * 100));
    this.callbacks.onTransferProgress({
      item: this.incomingMeta,
      direction: 'receive',
      transferredBytes: this.incomingBytes,
      percent: pct,
      speedBps: this.incomingBytes / elapsedSec,
      status: 'transferring',
    });
  }

  isConnected(): boolean {
    return this.dc?.readyState === 'open';
  }

  /**
   * Queues a Blob/File for chunked streaming over the active RTCDataChannel with backpressure.
   */
  sendBlob(blob: Blob, meta: Omit<P2PTransferItemMeta, 'id' | 'sizeBytes'>): Promise<void> {
    const item: P2PTransferItemMeta = {
      ...meta,
      id: `p2p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      sizeBytes: blob.size,
    };

    this.sendQueue = this.sendQueue.then(async () => {
      const dc = this.dc;
      if (!dc || dc.readyState !== 'open') {
        throw new Error('Chưa kết nối với thiết bị kia');
      }

      const startTime = performance.now();
      this.callbacks.onTransferProgress({
        item,
        direction: 'send',
        transferredBytes: 0,
        percent: 0,
        speedBps: 0,
        status: 'transferring',
      });

      dc.send(JSON.stringify({ type: 'meta', item }));

      const fullBuf = await blob.arrayBuffer();
      let offset = 0;
      let lastReport = 0;

      while (offset < fullBuf.byteLength) {
        if (this.closed || dc.readyState !== 'open') {
          this.callbacks.onTransferProgress({
            item,
            direction: 'send',
            transferredBytes: offset,
            percent: Math.round((offset / Math.max(1, fullBuf.byteLength)) * 100),
            speedBps: 0,
            status: 'error',
          });
          return;
        }

        // Backpressure: wait for DataChannel send buffer to drain below LOW_WATER_MARK
        if (dc.bufferedAmount > HIGH_WATER_MARK) {
          await new Promise<void>((resolve) => {
            const onLow = () => {
              dc.removeEventListener('bufferedamountlow', onLow);
              resolve();
            };
            dc.addEventListener('bufferedamountlow', onLow);
            window.setTimeout(onLow, 120);
          });
        }

        const end = Math.min(fullBuf.byteLength, offset + CHUNK_SIZE);
        dc.send(fullBuf.slice(offset, end));
        offset = end;

        const now = performance.now();
        if (now - lastReport > 90 || offset >= fullBuf.byteLength) {
          lastReport = now;
          const elapsedSec = Math.max(0.05, (now - startTime) / 1000);
          this.callbacks.onTransferProgress({
            item,
            direction: 'send',
            transferredBytes: offset,
            percent: Math.min(99, Math.round((offset / Math.max(1, fullBuf.byteLength)) * 100)),
            speedBps: offset / elapsedSec,
            status: 'transferring',
          });
        }
      }

      dc.send(JSON.stringify({ type: 'eof', id: item.id }));
      const totalSec = Math.max(0.05, (performance.now() - startTime) / 1000);
      this.callbacks.onTransferProgress({
        item,
        direction: 'send',
        transferredBytes: fullBuf.byteLength,
        percent: 100,
        speedBps: fullBuf.byteLength / totalSec,
        status: 'done',
      });
    });

    return this.sendQueue;
  }

  close(): void {
    this.closed = true;
    try {
      this.eventSource?.close();
    } catch {
      // ignore
    }
    this.eventSource = null;
    try {
      this.dc?.close();
    } catch {
      // ignore
    }
    this.dc = null;
    try {
      this.pc?.close();
    } catch {
      // ignore
    }
    this.pc = null;
  }
}
