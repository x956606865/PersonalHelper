-- Schedule candidate ranges; source summaries still come from the original tables.
CREATE INDEX tasks_schedule_planned_date ON tasks(planned_date);
CREATE INDEX tasks_schedule_due_date ON tasks(due_date);
CREATE INDEX tasks_schedule_planned_instant ON tasks(planned_instant);
CREATE INDEX tasks_schedule_due_instant ON tasks(due_instant);
CREATE INDEX tasks_schedule_completed ON tasks(completed_at);
CREATE INDEX calendar_events_schedule_all_day ON calendar_events(end_date) WHERE time_kind = 'all-day';
CREATE INDEX calendar_events_schedule_timed ON calendar_events(end_instant) WHERE time_kind = 'timed';
CREATE INDEX milestones_schedule_target ON milestones(target_date);
