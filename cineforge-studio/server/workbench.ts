/** Only an explicitly configured local workbench may embed the studio. */
export function localWorkbenchOrigin(value?: string): string | undefined {
  if (!value) return undefined;
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      url.origin !== value) {
    throw new Error('WORKBENCH_ORIGIN must be an exact loopback HTTP(S) origin');
  }
  return url.origin;
}
