export function pluginReply(text: string) {
  // ArkApi may reply before the base game sends its generic RCON acknowledgement.
  return text
    .replace(/\0/g, '')
    .replace(/Server received,\s*But no response!!\s*/gi, '')
    .trim();
}
