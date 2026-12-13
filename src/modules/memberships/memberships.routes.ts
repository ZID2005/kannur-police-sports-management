import { Router } from 'express';
import { UserRole } from '@prisma/client';
import {
  authenticate,
  requireGovtVerificationApproved,
  requirePasswordChanged,
  requireRole,
} from '../../middleware/auth.middleware';
import { bookingCheckoutLimiter } from '../../middleware/rateLimit';
import { validateBody, validateParams } from '../../middleware/validate.middleware';
import { MembershipsController } from './memberships.controller';
import {
  applyMembershipSchema,
  membershipIdParamSchema,
  renewMembershipParamSchema,
  renewMyMembershipSchema,
  updateMembershipPeriodSchema,
} from './memberships.schema';

const membershipsRouter = Router();

membershipsRouter.post(
  '/apply',
  authenticate,
  bookingCheckoutLimiter,
  requirePasswordChanged,
  requireGovtVerificationApproved,
  requireRole(UserRole.PUBLIC, UserRole.GOVT_PERSONNEL),
  validateBody(applyMembershipSchema),
  MembershipsController.apply
);

membershipsRouter.post(
  '/enroll',
  authenticate,
  bookingCheckoutLimiter,
  requirePasswordChanged,
  requireGovtVerificationApproved,
  requireRole(UserRole.PUBLIC, UserRole.GOVT_PERSONNEL),
  validateBody(applyMembershipSchema),
  MembershipsController.apply
);

membershipsRouter.get('/my', authenticate, MembershipsController.getMyMemberships);

membershipsRouter.get(
  '/:membershipId/id-card',
  authenticate,
  validateParams(renewMembershipParamSchema),
  MembershipsController.getMemberIdCard
);

membershipsRouter.post(
  '/:membershipId/id-card-saved',
  authenticate,
  validateParams(renewMembershipParamSchema),
  MembershipsController.markIdCardSaved
);

membershipsRouter.patch(
  '/:id/period',
  authenticate,
  bookingCheckoutLimiter,
  requirePasswordChanged,
  requireGovtVerificationApproved,
  requireRole(UserRole.PUBLIC, UserRole.GOVT_PERSONNEL),
  validateParams(membershipIdParamSchema),
  validateBody(updateMembershipPeriodSchema),
  MembershipsController.updatePeriod
);

membershipsRouter.post(
  '/:membershipId/renew',
  authenticate,
  bookingCheckoutLimiter,
  requirePasswordChanged,
  requireGovtVerificationApproved,
  requireRole(UserRole.PUBLIC, UserRole.GOVT_PERSONNEL),
  validateParams(renewMembershipParamSchema),
  validateBody(renewMyMembershipSchema),
  MembershipsController.renewMyMembership
);

export default membershipsRouter;
