import {
  AccountStatus,
  BookingLockMode,
  BookingType,
  CourtPartition,
  FacilityCode,
  Gender,
  GovtVerificationStatus,
  GstMode,
  ManagedSlotStatus,
  MembershipStatus,
  PaymentMode,
  PaymentReferenceType,
  PaymentStatus,
  PrismaClient,
  SessionWindow,
  UserCategory,
  UserRole,
} from '@prisma/client';
import { hashPassword } from '../src/utils/password';
import {
  formatDateToTime,
  formatEndDateToTime,
  getIndianFinancialYearCodeIst,
  getTodayIstDateStr,
  minutesToTime,
  parseDateOnly,
  parseTimeToDate,
} from '../src/utils/time';

const prisma = new PrismaClient();

export async function runSeed(client: PrismaClient = prisma) {
  console.log('==================================================================');
  console.log('Seeding Kannur City Police Sports Facilities Management Database...');
  console.log('==================================================================');

  // --------------------------------------------------------------------------
  // 1. SEED THE 4 FACILITIES
  // --------------------------------------------------------------------------
  const facilitiesData = [
    {
      code: FacilityCode.SYNTHETIC_TRACK,
      name: 'Kannur City Police 8-Lane Synthetic Athletic Track',
      operating_start: parseTimeToDate('05:30'),
      operating_end: parseTimeToDate('21:00'),
      slot_duration_mins: 60,
      daily_user_hour_cap: 2,
      monthly_member_cap: 300, // Strictly capped at 300 active members
      is_partitionable: false,
      gst_mode: GstMode.EXCLUSIVE,
      booking_lock_mode: BookingLockMode.SHARED_CAPACITY,
      slot_capacity: 40,
    },
    {
      code: FacilityCode.FOOTBALL_GROUND,
      name: 'Kannur Police Parade & Natural Turf Football Ground',
      operating_start: parseTimeToDate('06:00'),
      operating_end: parseTimeToDate('22:00'),
      slot_duration_mins: 60,
      daily_user_hour_cap: 4, // Up to 4 hours/day per user
      monthly_member_cap: null,
      is_partitionable: false,
      gst_mode: GstMode.EXCLUSIVE,
      booking_lock_mode: BookingLockMode.EXCLUSIVE,
      slot_capacity: 1,
    },
    {
      code: FacilityCode.POLICE_TURF,
      name: 'Kannur Police Floodlit Artificial Football Turf (7s / Dual 5s)',
      operating_start: parseTimeToDate('06:00'),
      operating_end: parseTimeToDate('24:00'),
      slot_duration_mins: 60,
      daily_user_hour_cap: 2, // Up to 2 hours/day per user
      monthly_member_cap: null,
      is_partitionable: true, // Partitionable into FULL, HALF_A, and HALF_B
      gst_mode: GstMode.EXCLUSIVE,
      booking_lock_mode: BookingLockMode.EXCLUSIVE,
      slot_capacity: 2,
    },
    {
      code: FacilityCode.BADMINTON_COURT,
      name: 'Kannur Police Indoor Wooden Badminton Court Complex',
      operating_start: parseTimeToDate('05:00'),
      operating_end: parseTimeToDate('22:00'),
      slot_duration_mins: 90,
      daily_user_hour_cap: 4, // Supports 90-min regular slots & up to 4-hr tournament hire
      monthly_member_cap: null,
      is_partitionable: false,
      gst_mode: GstMode.INCLUSIVE,
      booking_lock_mode: BookingLockMode.SHARED_CAPACITY,
      slot_capacity: 10,
    },
  ];

  const facilityMap = new Map<FacilityCode, string>();

  for (const fac of facilitiesData) {
    const record = await client.facility.upsert({
      where: { code: fac.code },
      update: {
        name: fac.name,
        operating_start: fac.operating_start,
        operating_end: fac.operating_end,
        slot_duration_mins: fac.slot_duration_mins,
        daily_user_hour_cap: fac.daily_user_hour_cap,
        monthly_member_cap: fac.monthly_member_cap,
        is_partitionable: fac.is_partitionable,
        gst_mode: fac.gst_mode,
        booking_lock_mode: fac.booking_lock_mode,
        slot_capacity: fac.slot_capacity,
      },
      create: fac,
    });
    facilityMap.set(fac.code, record.id);
    console.log(`[Facility Seeded] ${record.code} -> ${record.name} (ID: ${record.id})`);
  }

  // --------------------------------------------------------------------------
  // 2. SEED OFFICIAL TARIFFS (DO No. 704/2025/KC, DO No. 734/2026/KC & TURF CHART)
  // --------------------------------------------------------------------------
  const tariffsData = [
    // 2.1 SYNTHETIC_TRACK — Official 6-Month Pass (DO No. 704/2025/KC) + pro-rata Monthly fallback
    {
      facilityCode: FacilityCode.SYNTHETIC_TRACK,
      user_category: UserCategory.PUBLIC,
      booking_type: BookingType.SIX_MONTH_PASS,
      base_price: '2000.00',
      gst_percent: '18.00',
      is_active: true,
    },
    {
      facilityCode: FacilityCode.SYNTHETIC_TRACK,
      user_category: UserCategory.GOVT_PERSONNEL,
      booking_type: BookingType.SIX_MONTH_PASS,
      base_price: '1500.00',
      gst_percent: '18.00',
      is_active: true,
    },
    {
      facilityCode: FacilityCode.SYNTHETIC_TRACK,
      user_category: UserCategory.PUBLIC,
      booking_type: BookingType.MONTHLY_PASS,
      base_price: '333.33',
      gst_percent: '18.00',
      is_active: true,
    },
    {
      facilityCode: FacilityCode.SYNTHETIC_TRACK,
      user_category: UserCategory.GOVT_PERSONNEL,
      booking_type: BookingType.MONTHLY_PASS,
      base_price: '250.00',
      gst_percent: '18.00',
      is_active: true,
    },

    // 2.2 FOOTBALL_GROUND — Parade Ground Hourly Base & Full-Day Athletic Meet (DO No. 704/2025/KC)
    {
      facilityCode: FacilityCode.FOOTBALL_GROUND,
      user_category: UserCategory.PUBLIC,
      booking_type: BookingType.FULL_COURT,
      base_price: '2000.00',
      gst_percent: '18.00',
      is_active: true,
    },
    {
      facilityCode: FacilityCode.FOOTBALL_GROUND,
      user_category: UserCategory.GOVT_PERSONNEL,
      booking_type: BookingType.FULL_COURT,
      base_price: '2000.00',
      gst_percent: '18.00',
      is_active: true,
    },
    {
      facilityCode: FacilityCode.FOOTBALL_GROUND,
      user_category: UserCategory.PUBLIC,
      booking_type: BookingType.ATHLETIC_MEET,
      base_price: '15000.00',
      gst_percent: '18.00',
      is_active: true,
    },
    {
      facilityCode: FacilityCode.FOOTBALL_GROUND,
      user_category: UserCategory.GOVT_PERSONNEL,
      booking_type: BookingType.ATHLETIC_MEET,
      base_price: '7500.00',
      gst_percent: '18.00',
      is_active: true,
    },

    // 2.3 POLICE_TURF — Official Morning Base (Mon-Fri ₹1,000 Full / ₹750 Half; slot bands carry all 4 tiers)
    {
      facilityCode: FacilityCode.POLICE_TURF,
      user_category: UserCategory.PUBLIC,
      booking_type: BookingType.FULL_COURT,
      base_price: '1000.00',
      gst_percent: '18.00',
      is_active: true,
    },
    {
      facilityCode: FacilityCode.POLICE_TURF,
      user_category: UserCategory.GOVT_PERSONNEL,
      booking_type: BookingType.FULL_COURT,
      base_price: '1000.00',
      gst_percent: '18.00',
      is_active: true,
    },
    {
      facilityCode: FacilityCode.POLICE_TURF,
      user_category: UserCategory.PUBLIC,
      booking_type: BookingType.HALF_COURT,
      base_price: '750.00',
      gst_percent: '18.00',
      is_active: true,
    },
    {
      facilityCode: FacilityCode.POLICE_TURF,
      user_category: UserCategory.GOVT_PERSONNEL,
      booking_type: BookingType.HALF_COURT,
      base_price: '750.00',
      gst_percent: '18.00',
      is_active: true,
    },

    // 2.4 BADMINTON_COURT — DO No. 734/2026/KC (INCLUSIVE of 18% GST)
    {
      facilityCode: FacilityCode.BADMINTON_COURT,
      user_category: UserCategory.PUBLIC,
      booking_type: BookingType.FULL_COURT,
      base_price: '1000.00',
      gst_percent: '18.00',
      is_active: true,
    },
    {
      facilityCode: FacilityCode.BADMINTON_COURT,
      user_category: UserCategory.GOVT_PERSONNEL,
      booking_type: BookingType.FULL_COURT,
      base_price: '1000.00',
      gst_percent: '18.00',
      is_active: true,
    },
    {
      facilityCode: FacilityCode.BADMINTON_COURT,
      user_category: UserCategory.PUBLIC,
      booking_type: BookingType.MONTHLY_PASS,
      base_price: '1000.00',
      gst_percent: '18.00',
      is_active: true,
    },
    {
      facilityCode: FacilityCode.BADMINTON_COURT,
      user_category: UserCategory.GOVT_PERSONNEL,
      booking_type: BookingType.MONTHLY_PASS,
      base_price: '600.00',
      gst_percent: '18.00',
      is_active: true,
    },
    {
      facilityCode: FacilityCode.BADMINTON_COURT,
      user_category: UserCategory.PUBLIC,
      booking_type: BookingType.ADMISSION_FEE,
      base_price: '1000.00',
      gst_percent: '18.00',
      is_active: true,
    },
    {
      facilityCode: FacilityCode.BADMINTON_COURT,
      user_category: UserCategory.GOVT_PERSONNEL,
      booking_type: BookingType.ADMISSION_FEE,
      base_price: '1000.00',
      gst_percent: '18.00',
      is_active: true,
    },
    {
      facilityCode: FacilityCode.BADMINTON_COURT,
      user_category: UserCategory.PUBLIC,
      booking_type: BookingType.TOURNAMENT_HIRE,
      base_price: '3000.00',
      gst_percent: '18.00',
      is_active: true,
    },
    {
      facilityCode: FacilityCode.BADMINTON_COURT,
      user_category: UserCategory.GOVT_PERSONNEL,
      booking_type: BookingType.TOURNAMENT_HIRE,
      base_price: '2000.00',
      gst_percent: '18.00',
      is_active: true,
    },
  ];

  for (const t of tariffsData) {
    const facilityId = facilityMap.get(t.facilityCode)!;
    const tariff = await client.tariff.upsert({
      where: {
        uq_tariff_facility_category_type: {
          facility_id: facilityId,
          user_category: t.user_category,
          booking_type: t.booking_type,
        },
      },
      update: {
        base_price: t.base_price,
        gst_percent: t.gst_percent,
        is_active: t.is_active,
      },
      create: {
        facility_id: facilityId,
        user_category: t.user_category,
        booking_type: t.booking_type,
        base_price: t.base_price,
        gst_percent: t.gst_percent,
        is_active: t.is_active,
      },
    });
    console.log(
      `[Tariff Seeded] ${t.facilityCode} | ${t.user_category} | ${t.booking_type} -> Base INR ${tariff.base_price} (+${tariff.gst_percent}% GST)`
    );
  }

  // --------------------------------------------------------------------------
  // 2B. SEED OFFICIAL RECURRING TIME SLOTS & PRICING TIERS FOR ALL 4 FACILITIES
  // --------------------------------------------------------------------------
  type SeedSlotDef = {
    start_time: string;
    end_time: string;
    max_capacity: number;
    restricted_to_role: UserRole | null;
    min_batch_members: number | null;
    pricing_tier_label: string | null;
    public_rate_override: string | null;
    govt_rate_override: string | null;
    half_court_public_override: string | null;
    half_court_govt_override: string | null;
    weekend_public_rate_override: string | null;
    weekend_govt_rate_override: string | null;
    weekend_half_court_public_override: string | null;
    weekend_half_court_govt_override: string | null;
  };

  const buildOfficialSlots = (code: FacilityCode): SeedSlotDef[] => {
    const emptyOverrides = {
      restricted_to_role: null as UserRole | null,
      min_batch_members: null as number | null,
      pricing_tier_label: null as string | null,
      public_rate_override: null as string | null,
      govt_rate_override: null as string | null,
      half_court_public_override: null as string | null,
      half_court_govt_override: null as string | null,
      weekend_public_rate_override: null as string | null,
      weekend_govt_rate_override: null as string | null,
      weekend_half_court_public_override: null as string | null,
      weekend_half_court_govt_override: null as string | null,
    };

    if (code === FacilityCode.FOOTBALL_GROUND) {
      // DO No. 704/2025/KC: 16 hourly slots 06:00-22:00
      const list: SeedSlotDef[] = [];
      for (let hour = 6; hour < 22; hour += 1) {
        let tier = 'Morning';
        let rate = '2000.00';
        if (hour >= 10 && hour < 16) {
          tier = 'Daytime';
          rate = '1500.00';
        } else if (hour >= 16 && hour < 18) {
          tier = 'Late Afternoon';
          rate = '2500.00';
        } else if (hour >= 18) {
          tier = 'Floodlight Prime';
          rate = '5000.00';
        }
        list.push({
          ...emptyOverrides,
          start_time: minutesToTime(hour * 60),
          end_time: minutesToTime((hour + 1) * 60),
          max_capacity: 1,
          pricing_tier_label: tier,
          public_rate_override: rate,
          govt_rate_override: rate,
        });
      }
      return list;
    }

    if (code === FacilityCode.POLICE_TURF) {
      // Official Kannur City Police Turf rate chart: 18 hourly slots 06:00-24:00
      const list: SeedSlotDef[] = [];
      for (let hour = 6; hour < 24; hour += 1) {
        let tier = 'Morning';
        let wkdyFull: string | null = null; // Inherits ₹1,000/hr from facility Base Tariff
        let wkdyHalf: string | null = null; // Inherits ₹750/hr from facility Base Tariff
        let wkndFull: string | null = '1200.00';
        let wkndHalf: string | null = '800.00';

        if (hour >= 10 && hour < 17) {
          tier = 'Daytime Off-Peak';
          wkdyFull = '450.00';
          wkdyHalf = '350.00';
          wkndFull = '500.00';
          wkndHalf = '375.00';
        } else if (hour === 17) {
          tier = 'Twilight';
          wkdyFull = '900.00';
          wkdyHalf = '700.00';
          wkndFull = '1000.00';
          wkndHalf = '750.00';
        } else if (hour >= 18) {
          tier = 'Floodlight Prime';
          wkdyFull = '3000.00';
          wkdyHalf = '1500.00';
          wkndFull = null; // Same ₹3,000 / ₹1,500 on weekends
          wkndHalf = null;
        }

        list.push({
          ...emptyOverrides,
          start_time: minutesToTime(hour * 60),
          end_time: minutesToTime((hour + 1) * 60),
          max_capacity: 2,
          pricing_tier_label: tier,
          public_rate_override: wkdyFull,
          govt_rate_override: wkdyFull,
          half_court_public_override: wkdyHalf,
          half_court_govt_override: wkdyHalf,
          weekend_public_rate_override: wkndFull,
          weekend_govt_rate_override: wkndFull,
          weekend_half_court_public_override: wkndHalf,
          weekend_half_court_govt_override: wkndHalf,
        });
      }
      return list;
    }

    if (code === FacilityCode.BADMINTON_COURT) {
      // DO No. 734/2026/KC: 7 exact 90-minute slots (10-person shared cap, min 8 to activate batch)
      const windows: Array<{
        start: string;
        end: string;
        label: string;
        rate: string;
        role: UserRole | null;
      }> = [
        { start: '05:00', end: '06:30', label: 'Regular Monthly Batch', rate: '1000.00', role: null },
        { start: '06:30', end: '08:00', label: 'Regular Monthly Batch', rate: '1000.00', role: null },
        { start: '08:00', end: '09:30', label: 'Regular Monthly Batch', rate: '1000.00', role: null },
        { start: '09:30', end: '11:00', label: 'Regular Monthly Batch', rate: '1000.00', role: null },
        {
          start: '17:30',
          end: '19:00',
          label: 'Govt Employees Reserved',
          rate: '600.00',
          role: UserRole.GOVT_PERSONNEL,
        },
        { start: '19:00', end: '20:30', label: 'Regular Monthly Batch', rate: '1000.00', role: null },
        { start: '20:30', end: '22:00', label: 'Regular Monthly Batch', rate: '1000.00', role: null },
      ];
      return windows.map((w) => ({
        ...emptyOverrides,
        start_time: w.start,
        end_time: w.end,
        max_capacity: 10,
        restricted_to_role: w.role,
        min_batch_members: 8,
        pricing_tier_label: w.label,
        public_rate_override: w.rate,
        govt_rate_override: w.rate,
      }));
    }

    // SYNTHETIC_TRACK shared windows (Morning 05:30-09:00, Evening 18:00-21:00)
    return [
      {
        ...emptyOverrides,
        start_time: '05:30',
        end_time: '09:00',
        max_capacity: 40,
        pricing_tier_label: 'Morning Shared Window',
      },
      {
        ...emptyOverrides,
        start_time: '18:00',
        end_time: '21:00',
        max_capacity: 40,
        pricing_tier_label: 'Evening Shared Window',
      },
    ];
  };

  let seededSlotsCount = 0;
  for (const fac of facilitiesData) {
    const facilityId = facilityMap.get(fac.code)!;
    const officialSlots = buildOfficialSlots(fac.code);
    const officialStartSet = new Set(officialSlots.map((s) => s.start_time));

    // Remove stale recurring slots not in the official District Order schedule
    const existingSlots = await client.facilitySlot.findMany({
      where: { facility_id: facilityId, slot_date: null },
    });
    for (const stale of existingSlots) {
      if (!officialStartSet.has(formatDateToTime(stale.start_time))) {
        await client.facilitySlot.delete({ where: { id: stale.id } });
      }
    }
    const existingByStart = new Map(
      existingSlots
        .filter((s) => officialStartSet.has(formatDateToTime(s.start_time)))
        .map((s) => [formatDateToTime(s.start_time), s])
    );

    for (const slotDef of officialSlots) {
      const existing = existingByStart.get(slotDef.start_time);
      const dataFields = {
        end_time: parseTimeToDate(slotDef.end_time),
        max_capacity: slotDef.max_capacity,
        restricted_to_role: slotDef.restricted_to_role,
        min_batch_members: slotDef.min_batch_members,
        pricing_tier_label: slotDef.pricing_tier_label,
        public_rate_override: slotDef.public_rate_override,
        govt_rate_override: slotDef.govt_rate_override,
        half_court_public_override: slotDef.half_court_public_override,
        half_court_govt_override: slotDef.half_court_govt_override,
        weekend_public_rate_override: slotDef.weekend_public_rate_override,
        weekend_govt_rate_override: slotDef.weekend_govt_rate_override,
        weekend_half_court_public_override: slotDef.weekend_half_court_public_override,
        weekend_half_court_govt_override: slotDef.weekend_half_court_govt_override,
      };

      if (existing) {
        await client.facilitySlot.update({
          where: { id: existing.id },
          data: dataFields,
        });
      } else {
        await client.facilitySlot.create({
          data: {
            facility_id: facilityId,
            slot_date: null,
            start_time: parseTimeToDate(slotDef.start_time),
            status: ManagedSlotStatus.OPEN,
            block_reason: null,
            court_partition: CourtPartition.FULL,
            ...dataFields,
          },
        });
      }
      seededSlotsCount += 1;
    }
  }
  console.log(
    `[Facility Slots Seeded] ${seededSlotsCount} official recurring slots (Parade Ground 06-22, Turf 06-24 Mon-Fri/Sat-Sun, Badminton 7x90m)`
  );

  // --------------------------------------------------------------------------
  // 2C. SEED RECURRING WEEKLY BLOCKS (OFFICIAL FRIDAY MORNING PARADE RULE)
  // --------------------------------------------------------------------------
  const footballFacilityId = facilityMap.get(FacilityCode.FOOTBALL_GROUND)!;
  const fridayParadeLabel =
    'Weekly Friday Parade — Entry prohibited until 10:00 AM (DO No. 704/2025/KC)';
  const existingWeeklyBlocks = await client.facilityWeeklyBlock.findMany({
    where: {
      facility_id: footballFacilityId,
      day_of_week: 5,
    },
  });
  const matchingFridayBlock = existingWeeklyBlocks.find(
    (b) =>
      formatDateToTime(b.start_time) === '05:00' &&
      formatEndDateToTime(b.end_time, b.start_time) === '10:00'
  );
  if (matchingFridayBlock) {
    await client.facilityWeeklyBlock.update({
      where: { id: matchingFridayBlock.id },
      data: {
        public_label: fridayParadeLabel,
        is_active: true,
      },
    });
  } else {
    await client.facilityWeeklyBlock.create({
      data: {
        facility_id: footballFacilityId,
        day_of_week: 5, // Friday
        start_time: parseTimeToDate('05:00'),
        end_time: parseTimeToDate('10:00'),
        public_label: fridayParadeLabel,
        is_active: true,
      },
    });
  }
  console.log(
    `[Weekly Block Seeded] FOOTBALL_GROUND | Friday 05:00-10:00 -> ${fridayParadeLabel}`
  );

  // --------------------------------------------------------------------------
  // 3. SEED INITIAL ACCOUNTS (NO PHONE/MOBILE OR GOVERNMENT ID FIELDS)
  //    Locked 6-digit sequential admin_receipt_no: 000001, 000002, 000003, 000004...
  // --------------------------------------------------------------------------
  const adminPasswordHash = await hashPassword('KcpAdmin@2026!');
  const publicUserPasswordHash = await hashPassword('PriyaSports@2026!');
  const arjunPasswordHash = await hashPassword('ArjunSports@2026!');
  const kavyaPasswordHash = await hashPassword('KavyaSports@2026!');

  // 3.1 PUBLIC: priya_mohan (Locked Receipt #000001)
  const priyaMohan = await client.user.upsert({
    where: { username: 'priya_mohan' },
    update: {
      full_name: 'Priya Mohan',
      email: 'priya.mohan@example.org',
      role: UserRole.PUBLIC,
      account_status: AccountStatus.ACTIVE,
      govtVerificationStatus: GovtVerificationStatus.NONE,
      ban_reason: null,
      gender: Gender.FEMALE,
      date_of_birth: '1995-04-14',
      parent_name: 'Mohanan Nair',
      present_address: 'Haritha Nagar, House No. 24, Near Pallikunnu Junction',
      city_locality: 'Pallikunnu, Kannur',
      pin_code: '670004',
      permanent_address: 'Haritha Nagar, House No. 24, Pallikunnu, Kannur 670004',
      track_purpose: 'Daily fitness conditioning and 10K marathon preparation',
      is_registered_sportsperson: true,
      sport_discipline: 'Athletics',
      association_details: 'Kannur District Athletics Association',
    },
    create: {
      admin_receipt_no: '000001',
      username: 'priya_mohan',
      password_hash: publicUserPasswordHash,
      full_name: 'Priya Mohan',
      email: 'priya.mohan@example.org',
      role: UserRole.PUBLIC,
      account_status: AccountStatus.ACTIVE,
      govtVerificationStatus: GovtVerificationStatus.NONE,
      gender: Gender.FEMALE,
      date_of_birth: '1995-04-14',
      parent_name: 'Mohanan Nair',
      present_address: 'Haritha Nagar, House No. 24, Near Pallikunnu Junction',
      city_locality: 'Pallikunnu, Kannur',
      pin_code: '670004',
      permanent_address: 'Haritha Nagar, House No. 24, Pallikunnu, Kannur 670004',
      track_purpose: 'Daily fitness conditioning and 10K marathon preparation',
      is_registered_sportsperson: true,
      sport_discipline: 'Athletics',
      association_details: 'Kannur District Athletics Association',
      token_version: 0,
      must_change_password: false,
    },
  });
  console.log(`[User Seeded] PUBLIC -> username: '${priyaMohan.username}' (Receipt #${priyaMohan.admin_receipt_no})`);

  // 3.2 PUBLIC: arjun_menon (Locked Receipt #000002 — Demo RENEWAL_NEEDED member)
  const arjunMenon = await client.user.upsert({
    where: { username: 'arjun_menon' },
    update: {
      full_name: 'Arjun Menon',
      email: 'arjun.menon@example.org',
      role: UserRole.PUBLIC,
      account_status: AccountStatus.ACTIVE,
      govtVerificationStatus: GovtVerificationStatus.NONE,
      ban_reason: null,
      gender: Gender.MALE,
      date_of_birth: '1998-11-05',
      parent_name: 'Ramesh Menon',
      present_address: 'Rose Villa, Civil Station Road',
      city_locality: 'South Bazaar, Kannur',
      pin_code: '670002',
      permanent_address: 'Rose Villa, Civil Station Road, South Bazaar, Kannur 670002',
      track_purpose: 'Sprint drills and weekend turf football conditioning',
    },
    create: {
      admin_receipt_no: '000002',
      username: 'arjun_menon',
      password_hash: arjunPasswordHash,
      full_name: 'Arjun Menon',
      email: 'arjun.menon@example.org',
      role: UserRole.PUBLIC,
      account_status: AccountStatus.ACTIVE,
      govtVerificationStatus: GovtVerificationStatus.NONE,
      gender: Gender.MALE,
      date_of_birth: '1998-11-05',
      parent_name: 'Ramesh Menon',
      present_address: 'Rose Villa, Civil Station Road',
      city_locality: 'South Bazaar, Kannur',
      pin_code: '670002',
      permanent_address: 'Rose Villa, Civil Station Road, South Bazaar, Kannur 670002',
      track_purpose: 'Sprint drills and weekend turf football conditioning',
      token_version: 0,
      must_change_password: false,
    },
  });
  console.log(`[User Seeded] PUBLIC -> username: '${arjunMenon.username}' (Receipt #${arjunMenon.admin_receipt_no})`);

  // 3.3 PUBLIC: kavya_nair (Locked Receipt #000003 — Demo EXPIRING_SOON member)
  const kavyaNair = await client.user.upsert({
    where: { username: 'kavya_nair' },
    update: {
      full_name: 'Kavya S. Nair',
      email: 'kavya.nair@example.org',
      role: UserRole.PUBLIC,
      account_status: AccountStatus.ACTIVE,
      govtVerificationStatus: GovtVerificationStatus.NONE,
      ban_reason: null,
      gender: Gender.FEMALE,
      date_of_birth: '1999-07-03',
      parent_name: 'Suresh Nair',
      present_address: 'Sea Breeze Lane, House No. 9',
      city_locality: 'Payyambalam, Kannur',
      pin_code: '670001',
      permanent_address: 'Sea Breeze Lane, House No. 9, Payyambalam, Kannur 670001',
      track_purpose: 'Morning cardio and badminton agility workouts',
    },
    create: {
      admin_receipt_no: '000003',
      username: 'kavya_nair',
      password_hash: kavyaPasswordHash,
      full_name: 'Kavya S. Nair',
      email: 'kavya.nair@example.org',
      role: UserRole.PUBLIC,
      account_status: AccountStatus.ACTIVE,
      govtVerificationStatus: GovtVerificationStatus.NONE,
      gender: Gender.FEMALE,
      date_of_birth: '1999-07-03',
      parent_name: 'Suresh Nair',
      present_address: 'Sea Breeze Lane, House No. 9',
      city_locality: 'Payyambalam, Kannur',
      pin_code: '670001',
      permanent_address: 'Sea Breeze Lane, House No. 9, Payyambalam, Kannur 670001',
      track_purpose: 'Morning cardio and badminton agility workouts',
      token_version: 0,
      must_change_password: false,
    },
  });
  console.log(`[User Seeded] PUBLIC -> username: '${kavyaNair.username}' (Receipt #${kavyaNair.admin_receipt_no})`);

  // 3.4 STAFF_ADMIN: insp_rajeev (Locked Receipt #000004)
  const inspRajeev = await client.user.upsert({
    where: { username: 'insp_rajeev' },
    update: {
      full_name: 'Inspector Rajeev Kumar (Sports Admin)',
      email: 'insp.rajeev@kannurpolice.kerala.gov.in',
      role: UserRole.STAFF_ADMIN,
      account_status: AccountStatus.ACTIVE,
      govtVerificationStatus: GovtVerificationStatus.NONE,
      ban_reason: null,
      gender: Gender.MALE,
      designation: 'Inspector of Police (Sports Administration)',
      office_address: 'District Police Office, South Bazaar, Kannur 670002',
    },
    create: {
      admin_receipt_no: '000004',
      username: 'insp_rajeev',
      password_hash: adminPasswordHash,
      full_name: 'Inspector Rajeev Kumar (Sports Admin)',
      email: 'insp.rajeev@kannurpolice.kerala.gov.in',
      role: UserRole.STAFF_ADMIN,
      account_status: AccountStatus.ACTIVE,
      govtVerificationStatus: GovtVerificationStatus.NONE,
      gender: Gender.MALE,
      designation: 'Inspector of Police (Sports Administration)',
      office_address: 'District Police Office, South Bazaar, Kannur 670002',
      token_version: 0,
      must_change_password: false,
    },
  });
  console.log(`[User Seeded] STAFF_ADMIN -> username: '${inspRajeev.username}' (Receipt #${inspRajeev.admin_receipt_no})`);

  // Migration/seed safety: ensure any existing GOVT_PERSONNEL accounts in PostgreSQL are APPROVED
  // while PUBLIC users remain NONE so demo accounts and existing officers keep working seamlessly.
  if (typeof (client.user as any).updateMany === 'function') {
    await client.user.updateMany({
      where: {
        role: UserRole.GOVT_PERSONNEL,
        govtVerificationStatus: GovtVerificationStatus.NONE,
      },
      data: {
        govtVerificationStatus: GovtVerificationStatus.APPROVED,
        govtReviewedById: inspRajeev.id,
        govtReviewedAt: new Date(),
      },
    });
  }

  // Sync PostgreSQL sequence using $queryRawUnsafe (SELECT setval(...) returns a row)
  // so the next self-registered user continues sequentially past all seeded receipts.
  if (typeof (client as any).$queryRawUnsafe === 'function') {
    await (client as any).$queryRawUnsafe(
      `SELECT setval(
        'user_admin_receipt_seq',
        GREATEST(COALESCE((SELECT MAX("admin_receipt_no"::bigint) FROM "users" WHERE "admin_receipt_no" ~ '^[0-9]+$'), 0), 1),
        (SELECT EXISTS(SELECT 1 FROM "users" WHERE "admin_receipt_no" ~ '^[0-9]+$'))
      )`
    );
  }

  // 3B. Seed demo RENEWAL_NEEDED & EXPIRING_SOON memberships + matching GST receipts starting cleanly at 000001
  const trackFacilityId = facilityMap.get(FacilityCode.SYNTHETIC_TRACK)!;
  const seedFy = getIndianFinancialYearCodeIst();
  const todayIstDate = parseDateOnly(getTodayIstDateStr());

  const expiredEnd = new Date(todayIstDate);
  expiredEnd.setUTCDate(expiredEnd.getUTCDate() - 10);
  const expiredStart = new Date(expiredEnd);
  expiredStart.setUTCMonth(expiredStart.getUTCMonth() - 6);

  const expiringEnd = new Date(todayIstDate);
  expiringEnd.setUTCDate(expiringEnd.getUTCDate() + 3);
  const expiringStart = new Date(expiringEnd);
  expiringStart.setUTCMonth(expiringStart.getUTCMonth() - 6);

  const arjunSeededPass = await client.membership.upsert({
    where: { pass_code: 'KCP-MEM-000001' },
    update: {},
    create: {
      pass_code: 'KCP-MEM-000001',
      user_id: arjunMenon.id,
      facility_id: trackFacilityId,
      duration_months: 6,
      start_date: expiredStart,
      end_date: expiredEnd,
      session_window: SessionWindow.MORNING,
      track_purpose: 'Sprint drills and weekend turf football conditioning',
      declaration_accepted: true,
      status: MembershipStatus.EXPIRED,
      base_fee: '2000.00',
      concession_discount: '0.00',
      taxable_subtotal: '2000.00',
      gst_rate: '18.00',
      gst_mode: GstMode.EXCLUSIVE,
      gst_amount: '360.00',
      total_paid: '2360.00',
      officer_remarks: '6-month Synthetic Track pass expired — awaiting renewal.',
      id_card_saved_at: new Date(),
    },
  });

  const kavyaSeededPass = await client.membership.upsert({
    where: { pass_code: 'KCP-MEM-000002' },
    update: {},
    create: {
      pass_code: 'KCP-MEM-000002',
      user_id: kavyaNair.id,
      facility_id: trackFacilityId,
      duration_months: 6,
      start_date: expiringStart,
      end_date: expiringEnd,
      session_window: SessionWindow.EVENING,
      track_purpose: 'Morning cardio and badminton agility workouts',
      declaration_accepted: true,
      status: MembershipStatus.ACTIVE,
      base_fee: '2000.00',
      concession_discount: '0.00',
      taxable_subtotal: '2000.00',
      gst_rate: '18.00',
      gst_mode: GstMode.EXCLUSIVE,
      gst_amount: '360.00',
      total_paid: '2360.00',
      officer_remarks: 'Active 6-month Synthetic Track pass expiring in 3 days.',
      id_card_saved_at: new Date(),
    },
  });

  const existingArjunPayment = await client.payment.findFirst({
    where: {
      reference_type: PaymentReferenceType.MEMBERSHIP,
      reference_id: arjunSeededPass.id,
    },
  });
  if (!existingArjunPayment) {
    await client.payment.upsert({
      where: { receipt_no: `KCP-${seedFy}-000001` },
      update: {},
      create: {
        receipt_no: `KCP-${seedFy}-000001`,
        member_admin_receipt_no: arjunMenon.admin_receipt_no,
        reference_type: PaymentReferenceType.MEMBERSHIP,
        reference_id: arjunSeededPass.id,
        user_id: arjunMenon.id,
        payment_mode: PaymentMode.ONLINE_GATEWAY,
        payment_channel: 'ONLINE',
        base_fee: '2000.00',
        concession_discount: '0.00',
        taxable_subtotal: '2000.00',
        gst_rate: '18.00',
        gst_mode: GstMode.EXCLUSIVE,
        base_amount: '2000.00',
        gst_amount: '360.00',
        total_amount: '2360.00',
        total_paid: '2360.00',
        status: PaymentStatus.SETTLED,
      },
    });
  }

  const existingKavyaPayment = await client.payment.findFirst({
    where: {
      reference_type: PaymentReferenceType.MEMBERSHIP,
      reference_id: kavyaSeededPass.id,
    },
  });
  if (!existingKavyaPayment) {
    await client.payment.upsert({
      where: { receipt_no: `KCP-${seedFy}-000002` },
      update: {},
      create: {
        receipt_no: `KCP-${seedFy}-000002`,
        member_admin_receipt_no: kavyaNair.admin_receipt_no,
        reference_type: PaymentReferenceType.MEMBERSHIP,
        reference_id: kavyaSeededPass.id,
        user_id: kavyaNair.id,
        payment_mode: PaymentMode.ONLINE_GATEWAY,
        payment_channel: 'ONLINE',
        base_fee: '2000.00',
        concession_discount: '0.00',
        taxable_subtotal: '2000.00',
        gst_rate: '18.00',
        gst_mode: GstMode.EXCLUSIVE,
        base_amount: '2000.00',
        gst_amount: '360.00',
        total_amount: '2360.00',
        total_paid: '2360.00',
        status: PaymentStatus.SETTLED,
      },
    });
  }

  // Advance PostgreSQL sequences immediately after seeding so live bookings, renewals & memberships continue cleanly.
  // Use $executeRawUnsafe only for DDL (CREATE SEQUENCE) and $queryRawUnsafe for row-returning SELECT setval(...).
  if (/^\d{4}$/.test(seedFy)) {
    const fySeqName = `gst_receipt_seq_${seedFy}`;

    if (typeof (client as any).$executeRawUnsafe === 'function') {
      await (client as any).$executeRawUnsafe(
        `CREATE SEQUENCE IF NOT EXISTS "${fySeqName}" START 1 INCREMENT 1 MINVALUE 1`
      );
    }

    if (typeof (client as any).$queryRawUnsafe === 'function') {
      await (client as any).$queryRawUnsafe(
        `SELECT setval(
          'membership_pass_seq',
          GREATEST(COALESCE((SELECT MAX(substring("pass_code" FROM 9)::bigint) FROM "memberships" WHERE "pass_code" ~ '^KCP-MEM-[0-9]+$'), 0), 1),
          (SELECT EXISTS(SELECT 1 FROM "memberships" WHERE "pass_code" ~ '^KCP-MEM-[0-9]+$'))
        )`
      );

      const fyMaxExpr = `COALESCE((
        SELECT MAX(substring(code FROM 10)::bigint)
        FROM (
          SELECT "booking_code" AS code FROM "slot_bookings" WHERE "booking_code" ~ '^KCP-${seedFy}-[0-9]{6,}$'
          UNION ALL
          SELECT "receipt_no" AS code FROM "payments" WHERE "receipt_no" ~ '^KCP-${seedFy}-[0-9]{6,}$'
        ) seeded_fy_ids
      ), 0)`;

      const fyExistsExpr = `(SELECT EXISTS(
        SELECT 1 FROM "slot_bookings" WHERE "booking_code" ~ '^KCP-${seedFy}-[0-9]{6,}$'
        UNION ALL
        SELECT 1 FROM "payments" WHERE "receipt_no" ~ '^KCP-${seedFy}-[0-9]{6,}$'
      ))`;

      await (client as any).$queryRawUnsafe(
        `SELECT setval('${fySeqName}', GREATEST(${fyMaxExpr}, 1), ${fyExistsExpr})`
      );

      await (client as any).$queryRawUnsafe(
        `SELECT setval('gst_receipt_seq', GREATEST(${fyMaxExpr}, 1), ${fyExistsExpr})`
      );
    }
  }

  // --------------------------------------------------------------------------
  // 4. INITIAL IMMUTABLE AUDIT LOG ENTRY (append-only, idempotent on re-seed)
  // --------------------------------------------------------------------------
  const existingSeedAudit = await client.auditLog.findFirst({
    where: { action_category: 'SYSTEM_SEED' },
    select: { id: true },
  });
  if (!existingSeedAudit) {
    await client.auditLog.create({
      data: {
        officer_id: inspRajeev.id,
        action_category: 'SYSTEM_SEED',
        action_description:
          'Initialized Kannur City Police Sports Facilities database with 4 facilities, default tariffs, and initial accounts.',
        target_ref_id: inspRajeev.id,
        details: {
          facilitiesSeeded: facilitiesData.map((f) => f.code),
          tariffsSeededCount: tariffsData.length,
          accountsSeeded: ['priya_mohan', 'arjun_menon', 'kavya_nair', 'insp_rajeev'],
        },
        ip_address: '127.0.0.1',
      },
    });
  }

  console.log('==================================================================');
  console.log('Seed completed successfully.');
  console.log('==================================================================');
}

if (require.main === module) {
  runSeed()
    .catch((err) => {
      console.error('Database seed failed:', err);
      process.exit(1);
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
