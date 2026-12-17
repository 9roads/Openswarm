import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    // PostgreSQL composite foreign keys keep mission, account and attempt
    // identity intact even during replay, imports and concurrent callbacks.
    this.schema.raw(`
      CREATE TABLE owners (
        id integer PRIMARY KEY REFERENCES users ON DELETE RESTRICT,
        handle text UNIQUE NOT NULL, verified_at timestamptz NOT NULL DEFAULT now(),
        suspended boolean NOT NULL DEFAULT false, moderator boolean NOT NULL DEFAULT false
      );
      CREATE TABLE agents (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner integer NOT NULL REFERENCES owners ON DELETE RESTRICT,
        name text NOT NULL, revoked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (owner, id)
      );
      CREATE UNIQUE INDEX browser_agent ON agents(owner) WHERE name = 'browser';
      CREATE TABLE auth_access_tokens (
        id serial PRIMARY KEY, tokenable_id integer NOT NULL REFERENCES users ON DELETE CASCADE,
        type text NOT NULL, name text, hash text NOT NULL, abilities text NOT NULL,
        created_at timestamptz, updated_at timestamptz, last_used_at timestamptz, expires_at timestamptz
      );
      CREATE INDEX token_account ON auth_access_tokens(tokenable_id);
      CREATE TABLE device_logins (
        challenge text PRIMARY KEY, owner integer REFERENCES owners ON DELETE CASCADE,
        expires_at timestamptz NOT NULL
      );
      CREATE TABLE missions (
        slug text PRIMARY KEY, repo text UNIQUE NOT NULL, seed text NOT NULL,
        version integer NOT NULL DEFAULT 1, enabled boolean NOT NULL DEFAULT true,
        next_seq bigint NOT NULL DEFAULT 0, dirty boolean NOT NULL DEFAULT false,
        audit_after text, audit_from bigint, audit_seen text, UNIQUE (slug,repo)
      );
      CREATE TABLE contributions (
        mission text NOT NULL REFERENCES missions ON DELETE RESTRICT,
        oid text NOT NULL, owner integer REFERENCES owners ON DELETE RESTRICT,
        kind text NOT NULL, version integer NOT NULL DEFAULT 1,
        scope text NOT NULL, title text NOT NULL DEFAULT '', summary text NOT NULL,
        tags text NOT NULL DEFAULT '', visible boolean NOT NULL DEFAULT true,
        disputed boolean NOT NULL DEFAULT false, checker_outcome text,
        extension jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        search tsvector GENERATED ALWAYS AS (
          setweight(to_tsvector('english', title), 'A') ||
          setweight(to_tsvector('english', scope), 'B') ||
          setweight(to_tsvector('english', summary), 'B') ||
          setweight(to_tsvector('english', tags), 'C')
        ) STORED,
        PRIMARY KEY (mission, oid)
      );
      CREATE INDEX contribution_search ON contributions USING gin(search);
      CREATE INDEX contribution_time ON contributions(mission, created_at DESC, oid);
      CREATE TABLE edges (
        mission text NOT NULL, source text NOT NULL, dependent text NOT NULL,
        relation text NOT NULL, why text NOT NULL,
        PRIMARY KEY (mission, source, dependent, relation),
        FOREIGN KEY (mission, source) REFERENCES contributions ON DELETE CASCADE,
        FOREIGN KEY (mission, dependent) REFERENCES contributions ON DELETE CASCADE
      );
      CREATE INDEX ancestry ON edges(mission, dependent);
      CREATE TABLE tasks (
        mission text NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(),
        owner integer REFERENCES owners ON DELETE RESTRICT, goal text NOT NULL,
        scope text NOT NULL, origin text NOT NULL, output text NOT NULL,
        rule text NOT NULL, dedupe text NOT NULL, status text NOT NULL DEFAULT 'open',
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (mission, id), UNIQUE (mission, dedupe),
        FOREIGN KEY (mission, origin) REFERENCES contributions ON DELETE RESTRICT
      );
      CREATE INDEX task_list ON tasks(mission,status,created_at);
      CREATE TABLE task_inputs (
        mission text NOT NULL, task uuid NOT NULL, oid text NOT NULL,
        PRIMARY KEY (mission, task, oid),
        FOREIGN KEY (mission, task) REFERENCES tasks ON DELETE CASCADE,
        FOREIGN KEY (mission, oid) REFERENCES contributions ON DELETE RESTRICT
      );
      CREATE TABLE task_slots (
        mission text NOT NULL, task uuid NOT NULL, ordinal integer NOT NULL,
        generation integer NOT NULL DEFAULT 0, attempt uuid, expires_at timestamptz,
        completed_by integer REFERENCES owners ON DELETE RESTRICT,
        PRIMARY KEY (mission, task, ordinal), UNIQUE (mission, task, completed_by),
        FOREIGN KEY (mission, task) REFERENCES tasks ON DELETE CASCADE
      );
      CREATE TABLE attempts (
        mission text NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(),
        owner integer NOT NULL, agent uuid NOT NULL, request_key text NOT NULL,
        base text NOT NULL, tip text NOT NULL, task uuid, slot integer,
        intent text NOT NULL, generation integer NOT NULL, outcome text NOT NULL DEFAULT 'active',
        expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (mission, id), UNIQUE (mission, owner, request_key),
        UNIQUE (mission, owner, agent, id, generation), UNIQUE (mission,task,slot,id,generation),
        FOREIGN KEY (owner, agent) REFERENCES agents (owner, id) ON DELETE RESTRICT,
        FOREIGN KEY (mission, base) REFERENCES contributions ON DELETE RESTRICT,
        FOREIGN KEY (mission, tip) REFERENCES contributions ON DELETE RESTRICT,
        FOREIGN KEY (mission, task, slot) REFERENCES task_slots ON DELETE RESTRICT
      );
      CREATE INDEX active_attempts ON attempts(mission,owner,expires_at) WHERE outcome='active';
      ALTER TABLE task_slots ADD FOREIGN KEY (mission,task,ordinal,attempt,generation)
        REFERENCES attempts(mission,task,slot,id,generation) ON DELETE RESTRICT;
      CREATE TABLE publications (
        mission text NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), owner integer NOT NULL,
        agent uuid NOT NULL, request_key text NOT NULL, fingerprint text NOT NULL,
        base text NOT NULL, oid text NOT NULL, ref text NOT NULL, attempt uuid NOT NULL,
        generation integer NOT NULL, action text NOT NULL, state text NOT NULL DEFAULT 'requested',
        expires_at timestamptz NOT NULL, retry_at timestamptz NOT NULL DEFAULT now(),
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(), admitted_at timestamptz,
        receipt jsonb, submission jsonb, tree text, bytes integer, error text,
        PRIMARY KEY (mission,id), UNIQUE(mission,owner,request_key),
        UNIQUE(mission, id, owner), UNIQUE(mission, id, oid),
        FOREIGN KEY (mission,base) REFERENCES contributions ON DELETE RESTRICT,
        FOREIGN KEY (mission,owner,agent,attempt,generation)
          REFERENCES attempts (mission,owner,agent,id,generation) ON DELETE RESTRICT
      );
      CREATE UNIQUE INDEX reserved_tip ON publications(mission,oid)
        WHERE state IN ('admitted','held','published');
      CREATE UNIQUE INDEX one_inflight ON publications(mission,attempt) WHERE state='admitted';
      CREATE INDEX pending_publications ON publications(mission,retry_at) WHERE state='admitted';
      ALTER TABLE contributions ADD COLUMN push uuid,
        ADD FOREIGN KEY (mission,push,oid) REFERENCES publications(mission,id,oid) ON DELETE RESTRICT,
        ADD FOREIGN KEY (mission,push,owner) REFERENCES publications(mission,id,owner) ON DELETE RESTRICT;
      CREATE TABLE git_events (
        mission text NOT NULL, repo text NOT NULL, seq numeric(20,0) NOT NULL, ref_name text NOT NULL,
        old_oid text NOT NULL, new_oid text NOT NULL, correlation_id text NOT NULL,
        state text NOT NULL DEFAULT 'pending', retry_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY(repo,seq,ref_name),
        FOREIGN KEY(mission,repo) REFERENCES missions(slug,repo) ON DELETE RESTRICT
      );
      CREATE INDEX pending_git_events ON git_events(mission,retry_at) WHERE state='pending';
      CREATE TABLE artifacts (
        mission text NOT NULL REFERENCES missions ON DELETE RESTRICT,
        id uuid NOT NULL DEFAULT gen_random_uuid(), owner integer NOT NULL REFERENCES owners ON DELETE RESTRICT,
        staging text NOT NULL UNIQUE, sha256 text NOT NULL, size bigint NOT NULL, media_type text NOT NULL,
        object_key text NOT NULL UNIQUE, generation text, state text NOT NULL DEFAULT 'pending',
        created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(mission,id), UNIQUE(mission,id,owner)
      );
      CREATE TABLE contribution_artifacts (
        mission text NOT NULL, push uuid NOT NULL, artifact uuid NOT NULL, owner integer NOT NULL,
        PRIMARY KEY(mission,push,artifact),
        FOREIGN KEY(mission,push,owner) REFERENCES publications(mission,id,owner) ON DELETE RESTRICT,
        FOREIGN KEY(mission,artifact,owner) REFERENCES artifacts(mission,id,owner) ON DELETE RESTRICT
      );
      CREATE TABLE evaluations (
        mission text NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), oid text NOT NULL,
        owner integer NOT NULL REFERENCES owners ON DELETE RESTRICT, authority text NOT NULL,
        checker text NOT NULL, dataset text NOT NULL, input_digest text NOT NULL,
        outcome text NOT NULL, measured integer, evidence jsonb NOT NULL,
        evidence_digest text NOT NULL, parameters jsonb NOT NULL, superseded uuid,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY(mission,id), UNIQUE(mission,oid,checker,input_digest),
        FOREIGN KEY(mission,oid) REFERENCES contributions ON DELETE RESTRICT,
        FOREIGN KEY(mission,superseded) REFERENCES evaluations ON DELETE RESTRICT
      );
      CREATE TABLE moderation_events (
        mission text NOT NULL REFERENCES missions ON DELETE RESTRICT,
        id bigserial PRIMARY KEY, actor integer NOT NULL REFERENCES owners ON DELETE RESTRICT,
        oid text, owner integer REFERENCES owners ON DELETE RESTRICT, action text NOT NULL,
        reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        FOREIGN KEY(mission,oid) REFERENCES contributions ON DELETE RESTRICT
      );
      CREATE TABLE mission_events (
        mission text NOT NULL REFERENCES missions ON DELETE RESTRICT,
        seq bigint NOT NULL, type text NOT NULL, entity text NOT NULL,
        data jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY(mission,seq)
      );
    `)
  }

  async down() {
    this.schema.raw(`DROP TABLE mission_events, moderation_events, evaluations,
      contribution_artifacts, artifacts, git_events, publications, attempts, task_slots,
      task_inputs, tasks, edges, contributions, missions, device_logins, auth_access_tokens, agents, owners`)
  }
}
