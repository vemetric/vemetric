export type ReadRequestBodyResult =
  | { status: 'ok'; content: string; url: string }
  | { status: 'aborted' }
  | { status: 'error'; err: unknown; url: string };

export function isRequestAbortError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'name' in err && err.name === 'AbortError';
}

export async function readClonedRequestBody(req: Request): Promise<ReadRequestBodyResult> {
  if (req.signal?.aborted) {
    return { status: 'aborted' };
  }

  let url = req.url;
  try {
    const reqClone = req.clone();
    url = reqClone.url;
    const content = reqClone.body ? await reqClone.text() : '';
    return { status: 'ok', content, url };
  } catch (err) {
    if (isRequestAbortError(err) || req.signal?.aborted) {
      return { status: 'aborted' };
    }
    return { status: 'error', err, url };
  }
}
