// Not wired yet: the provider and its cost are the owner's call. A provider implements this and replaces `emailSignIn`.
export interface EmailSignIn {
  sendLink(email: string, handle: string | null): Promise<void>;
  redeem(token: string): Promise<{ handle: string } | null>;
}

export const emailSignIn: EmailSignIn | null = null;
