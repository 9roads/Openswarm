import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    this.schema.createTable('research_transfers', (table) => {
      table.text('mission').notNullable()
      table.uuid('id').notNullable().defaultTo(this.raw('gen_random_uuid()'))
      table.integer('owner').notNullable()
      table.uuid('agent').notNullable()
      table.uuid('attempt').notNullable()
      table.integer('generation').notNullable()
      table.text('base').nullable()
      table.text('oid').notNullable()
      table.text('request_key').notNullable()
      table.text('fingerprint').notNullable()
      table.jsonb('policy').notNullable()
      table.jsonb('manifest').notNullable()
      table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(this.now())
      table.timestamp('expires_at', { useTz: true }).notNullable()
      table.timestamp('completed_at', { useTz: true }).nullable()
      table.primary(['mission', 'id'])
      table.unique(['mission', 'id', 'owner'])
      table.unique(['mission', 'owner', 'request_key'])
      table
        .foreign(['mission', 'owner', 'agent', 'attempt', 'generation'])
        .references(['mission', 'owner', 'agent', 'id', 'generation'])
        .inTable('attempts')
        .onDelete('RESTRICT')
      table
        .foreign(['mission', 'base'])
        .references(['mission', 'oid'])
        .inTable('contributions')
        .onDelete('RESTRICT')
      table.index(['mission', 'expires_at'])
    })
    this.schema.createTable('transfer_objects', (table) => {
      table.text('mission').notNullable()
      table.uuid('transfer').notNullable()
      table.text('oid').notNullable()
      table.bigInteger('size').notNullable()
      table.uuid('artifact').notNullable()
      table.text('source').nullable()
      table.primary(['mission', 'transfer', 'oid'])
      table
        .foreign(['mission', 'transfer'])
        .references(['mission', 'id'])
        .inTable('research_transfers')
        .onDelete('CASCADE')
      table
        .foreign(['mission', 'artifact'])
        .references(['mission', 'id'])
        .inTable('artifacts')
        .onDelete('RESTRICT')
      table
        .foreign(['mission', 'source'])
        .references(['mission', 'oid'])
        .inTable('contributions')
        .onDelete('RESTRICT')
      table.index(['mission', 'artifact'])
    })
    this.schema.alterTable('publications', (table) => {
      table.uuid('transfer').nullable()
    })
    this.schema.raw(`
      ALTER TABLE publications ADD CONSTRAINT publications_mission_transfer_owner_foreign
        FOREIGN KEY (mission,transfer,owner) REFERENCES research_transfers(mission,id,owner) ON DELETE RESTRICT
    `)
    this.schema.createTable('publication_files', (table) => {
      table.text('mission').notNullable()
      table.uuid('push').notNullable()
      table.text('path').notNullable()
      table.text('blob').notNullable()
      table.text('sha256').notNullable()
      table.integer('bytes').notNullable()
      table.text('lfs_oid').nullable()
      table.bigInteger('lfs_size').nullable()
      table.uuid('artifact').nullable()
      table.text('generation').nullable()
      table.text('source').nullable()
      table.primary(['mission', 'push', 'path'])
      table
        .foreign(['mission', 'push'])
        .references(['mission', 'id'])
        .inTable('publications')
        .onDelete('RESTRICT')
      table
        .foreign(['mission', 'artifact'])
        .references(['mission', 'id'])
        .inTable('artifacts')
        .onDelete('RESTRICT')
      table
        .foreign(['mission', 'source'])
        .references(['mission', 'oid'])
        .inTable('contributions')
        .onDelete('RESTRICT')
      table.index(['mission', 'lfs_oid', 'lfs_size'])
      table.index(['mission', 'artifact'])
    })
    this.schema.raw(`
      CREATE INDEX owner_artifact_identity ON artifacts(mission,owner,sha256,size,state);
      CREATE INDEX staging_expiry ON artifacts(mission,upload_until) WHERE upload_until IS NOT NULL;
      CREATE UNIQUE INDEX publication_transfer ON publications(mission,transfer) WHERE transfer IS NOT NULL;
      CREATE INDEX research_original ON publication_files(mission,lfs_oid,artifact)
        WHERE source IS NULL AND lfs_oid IS NOT NULL;

      CREATE VIEW eligible_research_files AS
        SELECT f.mission,c.oid,c.owner,f.source,f.artifact,f.generation,f.lfs_oid,f.lfs_size
        FROM publication_files f
        JOIN publications p ON (p.mission,p.id)=(f.mission,f.push) AND p.state='published'
        JOIN contributions c ON (c.mission,c.push)=(p.mission,p.id) AND c.visible
        JOIN owners o ON o.id=c.owner AND NOT o.suspended
        WHERE f.lfs_oid IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM mission_suspensions s WHERE (s.mission,s.owner)=(f.mission,c.owner)
        );
    `)
  }

  async down() {
    this.schema.raw('DROP INDEX publication_transfer, staging_expiry, owner_artifact_identity')
    this.schema.raw('DROP VIEW eligible_research_files')
    this.schema.dropTable('publication_files')
    this.schema.alterTable('publications', (table) => table.dropColumn('transfer'))
    this.schema.dropTable('transfer_objects')
    this.schema.dropTable('research_transfers')
  }
}
