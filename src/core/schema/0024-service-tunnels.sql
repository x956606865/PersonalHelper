ALTER TABLE services ADD COLUMN tunnel_json TEXT CHECK (tunnel_json IS NULL OR json_type(tunnel_json) = 'object');
