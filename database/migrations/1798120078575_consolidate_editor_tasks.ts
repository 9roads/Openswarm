import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    // Preserve published work and the journal cursor. The first combined board
    // review can consider all three collections, including previously idle ones.
    this.schema.raw(`
      UPDATE editor_runs SET outcome='expired', finished_at=clock_timestamp()
        WHERE outcome='reserved';
      DELETE FROM editor_inputs;
      UPDATE editor_state SET lease=NULL, expires_at=NULL;
      UPDATE editor_state SET task='journal' WHERE task='update';
      DELETE FROM editor_state WHERE task IN ('methods','questions','lessons');
    `)
  }

  async down() {
    this.schema.raw(`
      UPDATE editor_runs SET outcome='expired', finished_at=clock_timestamp()
        WHERE outcome='reserved';
      DELETE FROM editor_inputs;
      UPDATE editor_state SET task='update', lease=NULL, expires_at=NULL WHERE task='journal';
      DELETE FROM editor_state WHERE task='highlights';
    `)
  }
}
