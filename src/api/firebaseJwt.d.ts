export interface VerifiedFirebaseTokenUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
}

export function verifyFirebaseIdToken(
  token: string,
  projectId: string
): Promise<VerifiedFirebaseTokenUser>;
