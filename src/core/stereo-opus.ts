// Opus is negotiated as mono speech unless the receiver asks for more; shared sound is stereo and often music
export function stereoOpus(sdp: string, bitrate: number): string {
  const map = /^a=rtpmap:(\d+) opus\/48000\/2/im.exec(sdp);
  if (!map) return sdp;
  const wanted = `stereo=1;sprop-stereo=1;maxaveragebitrate=${bitrate}`;
  const fmtp = new RegExp(`^a=fmtp:${map[1]} ([^\\r\\n]*)`, 'm');
  if (!fmtp.test(sdp)) return sdp.replace(map[0], `${map[0]}\r\na=fmtp:${map[1]} ${wanted}`);
  return sdp.replace(fmtp, (_line, given: string) =>
    `a=fmtp:${map[1]} ${[...given.split(';').filter(p => p && !/^\s*(stereo|sprop-stereo|maxaveragebitrate)=/.test(p)), wanted].join(';')}`);
}
