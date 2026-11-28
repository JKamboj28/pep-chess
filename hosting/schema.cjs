const { sqliteTable, integer, text, index, uniqueIndex } = require('drizzle-orm/sqlite-core');

exports.pondRooms = sqliteTable('pond_rooms', {
  id: text('id').primaryKey(),
  revision: integer('revision').notNull(),
  state: text('state').notNull(),
  secret: text('secret').notNull(),
  createKey: text('create_key'),
  joinKey: text('join_key'),
  whiteSeen: integer('white_seen'),
  blackSeen: integer('black_seen'),
  expiresAt: integer('expires_at').notNull(),
}, table => [
  uniqueIndex('pond_rooms_create_key_idx').on(table.createKey),
  index('pond_rooms_expiry_idx').on(table.expiresAt),
]);
