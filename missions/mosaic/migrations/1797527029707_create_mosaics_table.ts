import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    this.schema.raw(`CREATE TABLE mosaics (
      mission text NOT NULL, oid text NOT NULL, matched_lines integer NOT NULL,
      PRIMARY KEY(mission,oid), FOREIGN KEY(mission,oid) REFERENCES contributions ON DELETE CASCADE
    )`)
  }

  async down() {
    this.schema.dropTable('mosaics')
  }
}
