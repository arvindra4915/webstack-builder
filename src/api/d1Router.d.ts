export interface D1ApiOptions {
  projectId?: string;
}

export function handleD1ApiRequest(
  request: Request,
  db: unknown,
  options?: D1ApiOptions
): Promise<Response>;
