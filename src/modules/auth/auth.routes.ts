import { Router } from 'express';
import { authenticate } from '../../middleware/auth.middleware';
import {
  authLimiter,
  changePasswordLimiter,
  passwordResetLimiter,
} from '../../middleware/rateLimit';
import { validateBody } from '../../middleware/validate.middleware';
import { AuthController } from './auth.controller';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  updateProfileSchema,
} from './auth.schema';

const authRouter = Router();

authRouter.post('/register', authLimiter, validateBody(registerSchema), AuthController.register);
authRouter.post('/login', authLimiter, validateBody(loginSchema), AuthController.login);
authRouter.post('/logout', AuthController.logout);

authRouter.get('/recovery-config', AuthController.recoveryConfig);
authRouter.post(
  '/forgot-password',
  passwordResetLimiter,
  validateBody(forgotPasswordSchema),
  AuthController.forgotPassword
);
authRouter.post(
  '/reset-password',
  passwordResetLimiter,
  validateBody(resetPasswordSchema),
  AuthController.resetPassword
);

authRouter.post(
  '/change-password',
  authenticate,
  changePasswordLimiter,
  validateBody(changePasswordSchema),
  AuthController.changePassword
);

authRouter.get('/me', authenticate, AuthController.me);
authRouter.patch('/me', authenticate, validateBody(updateProfileSchema), AuthController.updateProfile);
authRouter.patch(
  '/profile',
  authenticate,
  validateBody(updateProfileSchema),
  AuthController.updateProfile
);

export default authRouter;
