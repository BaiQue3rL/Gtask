export function userError(error: unknown, fallback: string): string {
  const message = error instanceof Error
    ? error.message.replace(/^Error invoking remote method .*?: (Error: )?/, '').trim()
    : ''
  return message && !/^(?:net::|ERR_|SQLITE_|fetch failed)/i.test(message) ? message : fallback
}
