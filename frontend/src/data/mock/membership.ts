import type {
  MembershipDurationOption,
  MembershipGenderOption,
  MembershipSessionOption,
  MembershipStepDefinition,
} from '@/types/membership';

export const membershipOnboardingSteps: MembershipStepDefinition[] = [
  {
    step: 1,
    label: 'Member Details',
    subtitle: 'Gender, address & track profile',
  },
  {
    step: 2,
    label: 'Plan & Track Session',
    subtitle: 'Duration & daily training window',
  },
  {
    step: 3,
    label: 'Review & Activate',
    subtitle: 'Instant GST checkout & receipt',
  },
];

export const membershipGenderOptions: MembershipGenderOption[] = [
  { value: 'MALE', label: 'Male' },
  { value: 'FEMALE', label: 'Female' },
  { value: 'TRANSGENDER', label: 'Transgender' },
];

export const membershipDurationOptions: MembershipDurationOption[] = [
  {
    months: 1,
    label: '1 Month',
    daysLabel: '30 Days',
  },
  {
    months: 2,
    label: '2 Months',
    daysLabel: '60 Days',
  },
  {
    months: 3,
    label: '3 Months',
    daysLabel: '90 Days',
  },
  {
    months: 6,
    label: '6 Months',
    daysLabel: '180 Days',
    recommended: true,
  },
];

export const membershipSessionOptions: MembershipSessionOption[] = [
  {
    id: 'MORNING',
    label: 'Morning Session',
    hoursLabel: '05:30 AM – 09:00 AM',
  },
  {
    id: 'EVENING',
    label: 'Evening Session',
    hoursLabel: '06:00 PM – 09:00 PM',
  },
  {
    id: 'BOTH',
    label: 'Both Windows',
    hoursLabel: '05:30–09:00 AM & 06:00–09:00 PM',
  },
];
