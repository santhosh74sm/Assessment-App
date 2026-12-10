import router from './routes/index.ts';

export type { ExpiringAssessmentLike } from './routes/studentAssessments.ts';
export { isStudentTargetedByPublishedTest } from './services/publishTargeting.ts';
export type { TargetableStudent, TargetablePublishedTest } from './services/publishTargeting.ts';
export type { RawTargetInput, TargetStudentLean } from './routes/publishing.ts';
export type { FormattableDoc } from './routes/support.ts';

export default router;
