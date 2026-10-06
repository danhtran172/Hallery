import "dotenv/config";
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    // Migrations need a session connection (Supabase's session pooler, port 5432); the
    // app's transaction pooler cannot hold the locks and prepared statements migrate uses.
    url: process.env["DIRECT_URL"] ?? process.env["DATABASE_URL"],
  },
});
