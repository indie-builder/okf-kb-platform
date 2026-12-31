export const shellArg = (value: string) =>
  `'${value.replaceAll("'", "'\\''")}'`;
export const readPageCommand = (path: string, kbId: string) =>
  `okfkb read ${shellArg(path)} --kb ${kbId} --provenance`;
