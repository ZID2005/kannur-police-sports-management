import { AccountStatus, GovtVerificationStatus, UserRole } from '@prisma/client';

export interface AuthenticatedUser {
  id: string;
  username: string;
  full_name: string;
  email: string | null;
  role: UserRole;
  account_status: AccountStatus;
  govtVerificationStatus: GovtVerificationStatus;
  profile_photo_url: string | null;
  token_version: number;
  must_change_password: boolean;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}
