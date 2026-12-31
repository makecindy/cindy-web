import type { DesktopInput, RemoteDesktopVideoSettings } from '@cindy/device-link';

/** Stands in for the computer's side of a remote desktop stream: a canvas and a quiet tone, sent over a real connection. */
export function createDemoDesktopVideo(frame: () => string | null, input: (events: DesktopInput[]) => void) {
  let cleanups: (() => void)[] = [];
  const stop = () => {
    for (const cleanup of cleanups) cleanup();
    cleanups = [];
  };

  const start = async (
    sdp: string,
    settings: RemoteDesktopVideoSettings,
    gone: () => void,
  ): Promise<{ sdp: string }> => {
    const pc = new RTCPeerConnection();
    cleanups.push(() => pc.close());
    pc.onconnectionstatechange = () => pc.connectionState === 'failed' && gone();
    pc.ondatachannel = ({ channel }) => {
      channel.onclose = gone;
      channel.onmessage = ({ data }) => input((JSON.parse(String(data)) as { events?: DesktopInput[] }).events ?? []);
    };
    const canvas = document.createElement('canvas');
    canvas.width = 1440;
    canvas.height = 900;
    const context = canvas.getContext('2d')!;
    const picture = new Image();
    let ticks = 0;
    const timer = setInterval(() => {
      const jpeg = ticks % 10 === 0 ? frame() : null;
      if (jpeg) picture.src = `data:image/jpeg;base64,${jpeg}`;
      ticks += 1;
      if (picture.naturalWidth > 0) context.drawImage(picture, 0, 0, canvas.width, canvas.height);
      context.fillStyle = '#fff';
      context.font = '20px sans-serif';
      context.fillText(
        `${settings.quality} · ${settings.fps} fps · ${settings.audio ? 'sound' : 'silent'} · ${ticks}`,
        24,
        canvas.height - 24,
      );
    }, 1000 / settings.fps);
    cleanups.push(() => clearInterval(timer));
    const stream = canvas.captureStream(settings.fps);
    cleanups.push(() => stream.getTracks().forEach((track) => track.stop()));
    stream.getVideoTracks()[0]!.contentHint = 'detail';
    if (settings.audio) {
      const audio = new AudioContext();
      cleanups.push(() => void audio.close());
      const tone = audio.createOscillator();
      const volume = audio.createGain();
      const output = audio.createMediaStreamDestination();
      volume.gain.value = 0.03;
      tone.connect(volume).connect(output);
      tone.start();
      stream.addTrack(output.stream.getAudioTracks()[0]!);
    }
    await pc.setRemoteDescription({ type: 'offer', sdp });
    for (const track of stream.getTracks()) pc.addTrack(track, stream);
    await pc.setLocalDescription(await pc.createAnswer());
    if (pc.iceGatheringState !== 'complete') {
      await new Promise<void>((resolve, reject) => {
        cleanups.push(() => reject(new Error('The stream was replaced or stopped')));
        pc.onicegatheringstatechange = () => pc.iceGatheringState === 'complete' && resolve();
      });
    }
    return { sdp: pc.localDescription!.sdp };
  };

  let offers = 0;
  const answer = async (sdp: string, settings: RemoteDesktopVideoSettings): Promise<{ sdp: string }> => {
    const offer = ++offers;
    const gone = () => {
      if (offer === offers) stop();
    };
    stop();
    try {
      return await start(sdp, settings, gone);
    } catch (error) {
      gone();
      throw error;
    }
  };

  return { answer, stop };
}
