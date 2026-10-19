import { z } from 'zod';
import { resultSchema, validate } from './result';
import type { Result } from './result';
import { entityLookupSchema } from './organization';
import { createMilestoneSchema, updateMilestoneSchema, setMilestoneTasksSchema, setMilestoneAchievedSchema,
  deleteMilestoneSchema, listMilestonesSchema, milestoneSchema, milestonePageSchema, deletedMilestoneSchema } from './milestones';
import type { Milestone, MilestonePage, DeletedMilestone } from './milestones';

export const milestoneOperationSchema = z.enum(['milestones.create', 'milestones.get', 'milestones.list',
  'milestones.update', 'milestones.setTasks', 'milestones.setAchieved', 'milestones.delete']);
export type MilestoneOperation = z.infer<typeof milestoneOperationSchema>;
export type MilestoneReply = Result<Milestone | MilestonePage | DeletedMilestone>;
export const milestoneChannels = {
  'milestones.create': 'milestones:create', 'milestones.get': 'milestones:get', 'milestones.list': 'milestones:list',
  'milestones.update': 'milestones:update', 'milestones.setTasks': 'milestones:set-tasks',
  'milestones.setAchieved': 'milestones:set-achieved', 'milestones.delete': 'milestones:delete', changed: 'milestones:changed',
} as const;
const inputs: Record<MilestoneOperation, z.ZodType> = {
  'milestones.create': createMilestoneSchema, 'milestones.get': entityLookupSchema, 'milestones.list': listMilestonesSchema,
  'milestones.update': updateMilestoneSchema, 'milestones.setTasks': setMilestoneTasksSchema,
  'milestones.setAchieved': setMilestoneAchievedSchema, 'milestones.delete': deleteMilestoneSchema,
};
const single = resultSchema(milestoneSchema);
const outputs: Record<MilestoneOperation, z.ZodType<MilestoneReply>> = {
  'milestones.create': single, 'milestones.get': single, 'milestones.list': resultSchema(milestonePageSchema),
  'milestones.update': single, 'milestones.setTasks': single, 'milestones.setAchieved': single,
  'milestones.delete': resultSchema(deletedMilestoneSchema),
};
export function validateMilestoneInput(operation: MilestoneOperation, input: unknown): Result<unknown> {
  return validate(inputs[operation], input);
}
export function parseMilestoneReply(operation: MilestoneOperation, input: unknown): MilestoneReply | undefined {
  const parsed = outputs[operation].safeParse(input); return parsed.success ? parsed.data : undefined;
}
