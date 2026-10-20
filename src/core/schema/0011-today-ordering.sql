-- Preferences are independent of source task revisions and retain temporarily hidden IDs.
CREATE TABLE today_task_orders (
  date TEXT NOT NULL CHECK (
    length(date) = 10 AND substr(date, 1, 4) BETWEEN '0001' AND '9999'
    AND coalesce(strftime('%Y-%m-%d', date, '+0 days'), '') = date
  ),
  time_zone TEXT NOT NULL CHECK (length(time_zone) BETWEEN 1 AND 100),
  task_ids_json TEXT NOT NULL CHECK (json_valid(task_ids_json) AND json_type(task_ids_json) = 'array'),
  revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  PRIMARY KEY (date, time_zone)
) STRICT;
