import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    // Keep the published anchor FK while the immediate parent is still private.
    this.schema.alterTable('research_transfers', (t) => t.text('pending_base'))
    this.schema.createTable('screenings', (t) => {
      t.text('mission').notNullable()
      t.uuid('id').notNullable()
      t.uuid('attempt').notNullable()
      t.integer('owner').notNullable()
      t.uuid('agent').notNullable()
      t.integer('generation').notNullable()
      t.text('request_key').notNullable()
      t.text('base').nullable()
      t.text('oid').notNullable()
      t.text('action').notNullable()
      t.uuid('parent')
      t.text('state').notNullable().defaultTo('pending')
      t.jsonb('snapshot')
      t.text('reason')
      t.uuid('lease')
      t.uuid('editor').references('id').inTable('agents')
      t.timestamp('lease_until', { useTz: true })
      t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(this.now())
      t.timestamp('expires_at', { useTz: true }).notNullable()
      t.timestamp('retry_at', { useTz: true }).notNullable().defaultTo(this.now())
      t.timestamp('decided_at', { useTz: true })
      t.primary(['mission', 'id'])
      t.unique(['mission', 'owner', 'request_key'])
      t.unique(['mission', 'lease'])
      t.foreign(['mission', 'id', 'owner'])
        .references(['mission', 'id', 'owner'])
        .inTable('research_transfers')
      t.foreign(['mission', 'owner', 'agent', 'attempt', 'generation'])
        .references(['mission', 'owner', 'agent', 'id', 'generation'])
        .inTable('attempts')
      t.foreign(['mission', 'parent']).references(['mission', 'id']).inTable('screenings')
      t.index(['mission', 'parent'])
      t.index(['mission', 'attempt', 'created_at'])
      t.index(['mission', 'state', 'created_at'])
      t.index(['mission', 'state', 'retry_at'])
    })
    this.schema.raw(`
      CREATE UNIQUE INDEX screening_active_tip ON screenings(mission,oid) WHERE state IN ('pending','approved');
      CREATE UNIQUE INDEX screening_one_child ON screenings(mission,attempt,base)
        NULLS NOT DISTINCT WHERE state IN ('pending','approved');
      CREATE INDEX screening_agent ON screenings(mission,agent) WHERE state IN ('pending','approved');
      CREATE INDEX screening_reviewer ON screenings(mission,editor) WHERE state='pending';
      CREATE INDEX unsettled_screenings ON screenings(mission,attempt)
        WHERE state NOT IN ('published','rejected','expired','blocked');
      CREATE INDEX screening_expiry ON screenings(mission,expires_at) WHERE state='pending'
    `)
  }

  async down() {
    this.defer(async (db) => {
      if (await db.from('screenings').first())
        throw new Error('Preserve screening history before rollback')
    })
    this.schema.dropTable('screenings')
    this.schema.alterTable('research_transfers', (t) => t.dropColumn('pending_base'))
  }
}
