import React, { useEffect, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import type { Player } from '@/core/types/player';
import type { MessageEvent as RosMessageEvent } from '@/core/types/ros';
import { scheduleFrame } from '@/shared/utils/rafScheduler';
import { toNano } from '@/shared/utils/time';
import type { RawImageDecodeOptions } from './image-core/imageColorMode';
import type {
  ImageRenderOptions,
  ImageRenderWorkerEvent,
  ImageRenderWorkerRequest,
  ImageWorkerFrameEnvelope,
} from './image-core/imageWorkerProtocol';
import {
  getCompressedKind,
  isCompressedImageMessage,
  isFfmpegPacketImageMessage,
  isRawImageMessage,
  isVideoCompressedKind,
  prepareImageWorkerBytes,
  type ImageSurfaceStatus,
} from './image-core/imageTypes';
import type { ImageConfig } from './defaults';
import { TopicQuickPicker } from '../framework/TopicQuickPicker';
import ImageRenderWorkerClass from './image-core/ImageRender.worker.ts?worker&inline';

type ColorOptions = Pick<ImageConfig, 'colorMode' | 'flatColor' | 'gradient' | 'colorMap' | 'explicitAlpha' | 'minValue' | 'maxValue'>;

function configToRawDecodeOptions(opts: ColorOptions): Partial<RawImageDecodeOptions> {
  return {
    colorMode: opts.colorMode,
    flatColor: opts.flatColor,
    gradient: opts.gradient,
    colorMap: opts.colorMap,
    explicitAlpha: opts.explicitAlpha,
    minValue: opts.minValue,
    maxValue: opts.maxValue,
  };
}

export type ImagePanelProps = ImageConfig & {
  player: Player;
  panelId: string;
  setConfig: (next: ImageConfig | ((prev: ImageConfig) => ImageConfig)) => void;
};

export const ImagePanel: React.FC<ImagePanelProps> = (props) => {
  const { formatMessage } = useIntl();
  const {
    player,
    panelId,
    setConfig,
    topic,
    backgroundColor,
    showStatusText,
    fitMode,
    flipHorizontal,
    flipVertical,
    rotation,
    smoothing,
    colorMode,
    colorMap,
    gradient,
    flatColor,
    explicitAlpha,
    minValue,
    maxValue,
  } = props;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const workerDisposeTimerRef = useRef<number | null>(null);
  const transferredCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastPlaybackTimeNsRef = useRef<bigint | null>(null);
  const lastUiStatusRef = useRef<ImageSurfaceStatus>({ phase: 'idle' });
  const orderedVideoModeRef = useRef(false);
  const [status, setStatus] = useState<ImageSurfaceStatus>({ phase: 'idle' });
  const mainConsumerId = `${panelId}:image-main`;
  const videoConsumerId = `${panelId}:image-main-video`;

  // Worker lifecycle: init on mount, dispose on unmount
  useEffect(() => {
    const canvas = canvasRef.current;
    const viewport = viewportRef.current;
    if (!canvas || !viewport) {
      return;
    }
    if (typeof canvas.transferControlToOffscreen !== 'function') {
      const nextStatus: ImageSurfaceStatus = {
        phase: 'error',
        message: formatMessage({ id: 'panels.image.error.offscreenUnsupported' }),
      };
      lastUiStatusRef.current = nextStatus;
      setStatus(nextStatus);
      return;
    }

    if (workerDisposeTimerRef.current != null) {
      window.clearTimeout(workerDisposeTimerRef.current);
      workerDisposeTimerRef.current = null;
    }

    // Reuse existing worker/offscreen binding across React StrictMode double-mount probe.
    if (workerRef.current && transferredCanvasRef.current && transferredCanvasRef.current !== canvas) {
      workerRef.current.postMessage({ type: 'dispose' } satisfies ImageRenderWorkerRequest);
      workerRef.current.terminate();
      workerRef.current = null;
      transferredCanvasRef.current = null;
    }

    let worker = workerRef.current;
    if (!worker) {
      worker = new ImageRenderWorkerClass();
      workerRef.current = worker;
      const offscreen = canvas.transferControlToOffscreen();
      transferredCanvasRef.current = canvas;
      worker.postMessage(
        {
          type: 'init',
          canvas: offscreen,
        } satisfies ImageRenderWorkerRequest,
        [offscreen],
      );
    }

    worker.onmessage = (event) => {
      const data = event.data as ImageRenderWorkerEvent;
      if (data.type !== 'status') {
        return;
      }
      const nextStatus = data.status;
      if (isUiStatusEqual(lastUiStatusRef.current, nextStatus)) {
        return;
      }
      lastUiStatusRef.current = nextStatus;
      setStatus(nextStatus);
    };

    let lastCssW = -1;
    let lastCssH = -1;
    let lastDpr = -1;
    let cancelScheduledViewport: (() => void) | null = null;

    const applyViewportNow = () => {
      const rect = viewport.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const cssWidth = rect.width;
      const cssHeight = rect.height;
      if (cssWidth === lastCssW && cssHeight === lastCssH && dpr === lastDpr) {
        return;
      }
      lastCssW = cssWidth;
      lastCssH = cssHeight;
      lastDpr = dpr;
      worker.postMessage({
        type: 'viewport',
        viewport: { cssWidth, cssHeight, devicePixelRatio: dpr },
      } satisfies ImageRenderWorkerRequest);
    };

    const scheduleViewport = () => {
      cancelScheduledViewport?.();
      cancelScheduledViewport = scheduleFrame(applyViewportNow);
    };

    applyViewportNow();
    const resizeObserver = new ResizeObserver(scheduleViewport);
    resizeObserver.observe(viewport);
    window.addEventListener('resize', scheduleViewport);

    return () => {
      cancelScheduledViewport?.();
      cancelScheduledViewport = null;
      window.removeEventListener('resize', scheduleViewport);
      resizeObserver.disconnect();
      workerDisposeTimerRef.current = window.setTimeout(() => {
        const activeWorker = workerRef.current;
        if (!activeWorker) return;
        activeWorker.postMessage({ type: 'dispose' } satisfies ImageRenderWorkerRequest);
        activeWorker.terminate();
        workerRef.current = null;
        transferredCanvasRef.current = null;
        lastUiStatusRef.current = { phase: 'idle' };
        setStatus({ phase: 'idle' });
        workerDisposeTimerRef.current = null;
      }, 0);
    };
  }, [formatMessage]);

  // High-frequency image frames bypass messageBus. Still images/raw frames use
  // latest-only; video codecs switch to an ordered lane so delta frames are not dropped.
  useEffect(() => {
    if (!topic) {
      return;
    }
    const worker = workerRef.current;
    if (!worker) {
      return;
    }
    orderedVideoModeRef.current = false;
    worker.postMessage({ type: 'reset' } satisfies ImageRenderWorkerRequest);
    player.registerHighFrequencyConsumer(mainConsumerId, {
      topic,
      lane: 'video',
      mode: 'latest',
      onLatestMessage: (message) => {
        if (isVideoMessageEvent(message)) {
          if (orderedVideoModeRef.current) {
            return;
          }
          orderedVideoModeRef.current = true;
          player.registerHighFrequencyConsumer(videoConsumerId, {
            topic,
            lane: 'video',
            mode: 'all',
            onMessageBatch: (messages) => {
              for (const event of messages) {
                if (isVideoMessageEvent(event)) {
                  postImageFrame(worker, event);
                }
              }
            },
          });
        }
        postImageFrame(worker, message);
      },
      onMessageBatch: (messages) => {
        if (orderedVideoModeRef.current) {
          return;
        }
        const latest = messages.at(-1);
        if (latest) {
          postImageFrame(worker, latest);
        }
      },
    });

    return () => {
      player.unregisterHighFrequencyConsumer(mainConsumerId);
      player.unregisterHighFrequencyConsumer(videoConsumerId);
      worker.postMessage({ type: 'reset' } satisfies ImageRenderWorkerRequest);
    };
  }, [player, mainConsumerId, videoConsumerId, topic]);

  // Reset on playback rewind
  useEffect(() => {
    return player.subscribeCurrentTime((time) => {
      const nowNs = toNano(time);
      const previousNs = lastPlaybackTimeNsRef.current;
      if (previousNs != null && nowNs + 5_000_000n < previousNs) {
        workerRef.current?.postMessage({ type: 'reset' } satisfies ImageRenderWorkerRequest);
      }
      lastPlaybackTimeNsRef.current = nowNs;
    });
  }, [player]);

  // Send color/depth decode options when they change — triggers immediate redraw in worker
  useEffect(() => {
    const worker = workerRef.current;
    if (!worker) {
      return;
    }
    worker.postMessage({
      type: 'rawDecodeOptions',
      options: configToRawDecodeOptions({
        colorMode,
        colorMap,
        gradient,
        flatColor,
        explicitAlpha,
        minValue,
        maxValue,
      }),
    } satisfies ImageRenderWorkerRequest);
  }, [colorMode, colorMap, gradient, flatColor, explicitAlpha, minValue, maxValue]);

  // Send render options (flip/rotation/smoothing/fitMode) — triggers immediate redraw
  useEffect(() => {
    const worker = workerRef.current;
    if (!worker) {
      return;
    }
    const options: ImageRenderOptions = {
      backgroundColor,
      flipHorizontal,
      flipVertical,
      rotationDeg: rotation,
      smoothing,
      fitMode,
    };
    worker.postMessage({ type: 'renderOptions', options } satisfies ImageRenderWorkerRequest);
  }, [backgroundColor, flipHorizontal, flipVertical, rotation, smoothing, fitMode]);

  const statusText = getStatusText(status);

  return (
    <div
      className="flex flex-col h-full overflow-hidden relative"
      style={{ background: backgroundColor }}
      data-testid="image-panel"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-zinc-800 bg-zinc-950">
        <TopicQuickPicker
          value={topic}
          onChange={(nextTopic) => setConfig((prev) => ({ ...prev, topic: nextTopic }))}
          typeIncludes={['image', 'CompressedImage', 'FFMPEGPacket', 'ffmpeg']}
          placeholder={formatMessage({ id: 'panels.framework.topicPicker.imagePlaceholder' })}
          className="min-w-0 flex-1"
          triggerClassName="border-zinc-700 bg-zinc-950 text-zinc-100 hover:bg-zinc-900 hover:text-zinc-50"
        />
      </div>
      <div
        ref={viewportRef}
        className="flex-1 relative min-h-0 min-w-0 flex items-center justify-center"
      >
        <canvas
          ref={canvasRef}
          className="w-full h-full block"
          data-testid="image-panel-canvas"
        />
        {showStatusText && statusText && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none text-white/40 italic text-xs">
            {statusText}
          </div>
        )}
        {showStatusText && status.phase === 'ready' && status.width && status.height && (
          <div
            className="absolute bottom-0 left-0 right-0 px-2 py-1 text-white/30 text-[10px] font-mono truncate pointer-events-none"
            data-testid="image-panel-status"
          >
            {status.width}x{status.height} {status.encoding ?? ''}
          </div>
        )}
      </div>
    </div>
  );
};

function getStatusText(status: ImageSurfaceStatus): string | null {
  if (status.phase === 'idle') {
    return 'Waiting for image data';
  }
  if (status.phase === 'error') {
    return status.message ?? 'Image decode failed';
  }
  if (status.phase === 'decoding' && !status.width && !status.height) {
    return 'Decoding latest frame...';
  }
  return null;
}

function isUiStatusEqual(a: ImageSurfaceStatus, b: ImageSurfaceStatus): boolean {
  return (
    a.phase === b.phase &&
    a.width === b.width &&
    a.height === b.height &&
    a.encoding === b.encoding &&
    a.message === b.message
  );
}

type PreparedImageWorkerFrame = {
  frame: ImageWorkerFrameEnvelope;
  transfer: Transferable[];
};

function toWorkerFrame(messageEvent: RosMessageEvent): PreparedImageWorkerFrame | null {
  const message = messageEvent.message;
  if (isFfmpegPacketImageMessage(message)) {
    const payload = prepareImageWorkerBytes(message.data);
    if (!payload) {
      return null;
    }
    return {
      frame: {
        kind: 'compressed',
        receiveTime: messageEvent.receiveTime,
        format: message.encoding,
        flags: message.flags,
        data: payload.data,
      },
      transfer: payload.transfer,
    };
  }
  if (isCompressedImageMessage(message)) {
    const payload = prepareImageWorkerBytes(message.data);
    if (!payload) {
      return null;
    }
    return {
      frame: {
        kind: 'compressed',
        receiveTime: messageEvent.receiveTime,
        format: message.format,
        data: payload.data,
      },
      transfer: payload.transfer,
    };
  }
  if (isRawImageMessage(message)) {
    const payload = prepareImageWorkerBytes(message.data);
    if (!payload) {
      return null;
    }
    return {
      frame: {
        kind: 'raw',
        receiveTime: messageEvent.receiveTime,
        encoding: message.encoding,
        width: message.width,
        height: message.height,
        step: message.step,
        isBigEndian: message.is_bigendian,
        data: payload.data,
      },
      transfer: payload.transfer,
    };
  }
  return null;
}

function postImageFrame(worker: Worker, messageEvent: RosMessageEvent): void {
  const next = toWorkerFrame(messageEvent);
  if (!next) {
    return;
  }
  worker.postMessage(
    { type: 'frame', frame: next.frame } satisfies ImageRenderWorkerRequest,
    next.transfer,
  );
}

function isVideoMessageEvent(messageEvent: RosMessageEvent): boolean {
  const message = messageEvent.message;
  if (isFfmpegPacketImageMessage(message)) {
    return isVideoCompressedKind(getCompressedKind(message.encoding));
  }
  return isCompressedImageMessage(message) && isVideoCompressedKind(getCompressedKind(message.format));
}
