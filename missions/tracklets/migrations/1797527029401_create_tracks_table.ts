import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    this.schema.raw(`CREATE TABLE tracks (
      mission text NOT NULL, dataset text NOT NULL, detections text NOT NULL, oid text NOT NULL,
      PRIMARY KEY (mission,dataset,detections),
      FOREIGN KEY (mission,oid) REFERENCES contributions ON DELETE CASCADE
    )`)
  }

  async down() {
    this.schema.dropTable('tracks')
  }
}
