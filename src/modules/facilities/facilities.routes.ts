import { Router } from 'express';
import { optionalAuthenticate } from '../../middleware/auth.middleware';
import { validateParams, validateQuery } from '../../middleware/validate.middleware';
import { FacilitiesController } from './facilities.controller';
import {
  facilityAvailabilitySummaryQuerySchema,
  facilityCodeParamSchema,
  facilitySlotsQuerySchema,
} from './facilities.schema';

const facilitiesRouter = Router();

facilitiesRouter.get('/', optionalAuthenticate, FacilitiesController.listFacilities);

facilitiesRouter.get(
  '/:code/slots',
  optionalAuthenticate,
  validateParams(facilityCodeParamSchema),
  validateQuery(facilitySlotsQuerySchema),
  FacilitiesController.getPublicSlots
);

facilitiesRouter.get(
  '/:code/availability-summary',
  optionalAuthenticate,
  validateParams(facilityCodeParamSchema),
  validateQuery(facilityAvailabilitySummaryQuerySchema),
  FacilitiesController.getAvailabilitySummary
);

export default facilitiesRouter;
