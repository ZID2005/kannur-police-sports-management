import { Request, Response, NextFunction } from 'express';
import { setSessionCookie } from '../../utils/jwt';
import { PenResubmitInput } from './users.schema';
import { UsersService } from './users.service';

export class UsersController {
  /**
   * PATCH /api/users/me/pen-resubmit
   */
  static async resubmitPen(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const payload = req.body as PenResubmitInput;
      const { user } = await UsersService.resubmitPen(req.user!.id, payload);

      res.status(200).json({
        success: true,
        message: 'PEN number updated and resubmitted for Kannur City Police admin verification.',
        data: { user },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/users/me/switch-to-public
   */
  static async switchToPublic(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { user, token } = await UsersService.switchToPublic(req.user!.id);

      setSessionCookie(res, token);

      res.status(200).json({
        success: true,
        message:
          'Your account has been switched to General Public. You now have immediate access at standard tariffs.',
        data: { user },
      });
    } catch (error) {
      next(error);
    }
  }
}
