import { Request, Response, NextFunction } from 'express';
import { FacilitiesService } from './facilities.service';

export class FacilitiesController {
  /**
   * GET /api/facilities
   * Lists all facilities (core + admin-created) with operating hours, operational status,
   * daily user hour caps, partition rules, and active tariffs for the user's category.
   */
  static async listFacilities(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const facilities = await FacilitiesService.listFacilities(req.user?.role);

      res.status(200).json({
        success: true,
        data: { facilities },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/facilities/:code/slots?date=YYYY-MM-DD
   * Member/public slot availability endpoint synchronized with live admin facility & slot controls.
   */
  static async getPublicSlots(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const code = req.params.code;
      const date = req.query.date as string;

      const result = await FacilitiesService.getPublicFacilitySlots(
        code,
        date,
        req.user?.role,
        req.user?.id
      );

      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/facilities/:code/availability-summary?start_date=YYYY-MM-DD&days=7
   * Lightweight multi-day availability rollup (up to 14 days) for the Member Portal 7-day date strip.
   */
  static async getAvailabilitySummary(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const code = req.params.code;
      const startDate = req.query.start_date as string | undefined;
      const days = Number(req.query.days ?? 7);

      const result = await FacilitiesService.getFacilityAvailabilitySummary(
        code,
        startDate,
        days
      );

      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/admin/facilities/:code/slots?date=YYYY-MM-DD
   * Admin slot breakdown endpoint returning full details (AVAILABLE, BOOKED, AUTHORITY_BLOCKED)
   * with internal_reason, booking_code, and user full_name.
   */
  static async getAdminSlots(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const code = req.params.code;
      const date = req.query.date as string;

      const result = await FacilitiesService.getAdminFacilitySlots(code, date);

      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }
}
