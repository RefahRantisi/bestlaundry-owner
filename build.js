const fs = require("fs");

const required = [
  "SUPABASE_URL",
  "SUPABASE_ANON_KEY",
  "OWNER_APP_URL",
  "EMPLOYEE_APP_URL"
];

const missing = required.filter((name) => !process.env[name]);
if (missing.length) {
  throw new Error(`Missing Vercel environment variables: ${missing.join(", ")}`);
}

const config = `window.BESTLAUNDRY_CONFIG = {
  SUPABASE_URL: ${JSON.stringify(process.env.SUPABASE_URL)},
  SUPABASE_ANON_KEY: ${JSON.stringify(process.env.SUPABASE_ANON_KEY)},
  OWNER_APP_URL: ${JSON.stringify(process.env.OWNER_APP_URL)},
  EMPLOYEE_APP_URL: ${JSON.stringify(process.env.EMPLOYEE_APP_URL)},
  GOOGLE_CLIENT_ID: ${JSON.stringify(process.env.GOOGLE_CLIENT_ID || "")}
};
`;

fs.writeFileSync("config.js", config, "utf8");
console.log("Generated config.js from Vercel environment variables.");
