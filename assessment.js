// DemoMed Healthcare API - Patient Risk Assessment
// Run with: node assessment.js

const API_KEY = "ak_79fb8edfcf106c15eb4fe54b79a1c169208cb846238a9683";
const BASE_URL = "https://assessment.ksensetech.com/api";

// Retry logic for 429/500/503 errors
async function fetchWithRetry(url, options = {}, retries = 6, baseDelay = 1000) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, options);
      if (res.status === 429 || res.status === 503 || res.status === 500) {
        const wait = baseDelay * Math.pow(2, i);
        console.log(`  [${res.status}] Retry ${i + 1}/${retries} in ${wait}ms...`);
        await sleep(wait);
        continue;
      }
      return res;
    } catch (e) {
      if (i === retries - 1) throw e;
      await sleep(baseDelay);
    }
  }
  throw new Error(`Failed after ${retries} retries: ${url}`);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Fetch ALL patients across all pages
async function fetchAllPatients() {
  const patients = [];
  let page = 1;
  const limit = 20;

  // First request to get total
  const firstRes = await fetchWithRetry(`${BASE_URL}/patients?page=1&limit=${limit}`, {
    headers: { "x-api-key": API_KEY }
  });
  const firstJson = await firstRes.json();
  patients.push(...(firstJson.data || []));

  const total = firstJson.pagination?.total || 0;
  const totalPages = Math.ceil(total / limit);
  console.log(`Total patients: ${total}, Pages: ${totalPages}`);

  for (page = 2; page <= totalPages; page++) {
    await sleep(400); // Avoid rate limiting
    console.log(`  Fetching page ${page}/${totalPages}...`);
    const res = await fetchWithRetry(`${BASE_URL}/patients?page=${page}&limit=${limit}`, {
      headers: { "x-api-key": API_KEY }
    });
    const json = await res.json();
    patients.push(...(json.data || []));
  }

  return patients;
}

// ─── RISK SCORING ───────────────────────────────────────────────

function scoreBP(bp) {
  if (!bp || typeof bp !== "string" || bp.trim() === "") return { score: 0, invalid: true };

  const parts = bp.split("/");
  if (parts.length !== 2) return { score: 0, invalid: true };

  const sStr = parts[0].trim();
  const dStr = parts[1].trim();
  if (sStr === "" || dStr === "") return { score: 0, invalid: true };

  const s = Number(sStr);
  const d = Number(dStr);
  if (!Number.isFinite(s) || !Number.isFinite(d)) return { score: 0, invalid: true };

  if (s >= 140 || d >= 90) return { score: 4, invalid: false };  // Stage 2
  if (s >= 130 || d >= 80) return { score: 3, invalid: false };  // Stage 1
  if (s >= 120 && s <= 129 && d < 80) return { score: 2, invalid: false }; // Elevated
  if (s < 120 && d < 80) return { score: 1, invalid: false };    // Normal
  return { score: 0, invalid: true };
}

function scoreTemp(temp) {
  if (temp === null || temp === undefined || temp === "") return { score: 0, invalid: true };
  const t = Number(temp);
  if (!Number.isFinite(t)) return { score: 0, invalid: true };

  if (t >= 101.0) return { score: 2, invalid: false };
  if (t >= 99.6)  return { score: 1, invalid: false };
  return { score: 0, invalid: false };
}

function scoreAge(age) {
  if (age === null || age === undefined || age === "") return { score: 0, invalid: true };
  const a = Number(age);
  if (!Number.isFinite(a)) return { score: 0, invalid: true };

  if (a > 65) return { score: 2, invalid: false };
  return { score: 1, invalid: false }; // <40 and 40-65 both = 1 point
}

function hasFever(temp) {
  if (temp === null || temp === undefined || temp === "") return false;
  const t = Number(temp);
  return Number.isFinite(t) && t >= 99.6;
}

// ─── MAIN ───────────────────────────────────────────────────────

async function main() {
  console.log("=== DemoMed Patient Risk Assessment ===\n");
  console.log("Fetching all patients...");

  const patients = await fetchAllPatients();
  console.log(`\nLoaded ${patients.length} patients.\n`);

  const highRisk = [];
  const feverPatients = [];
  const dataQualityIssues = [];

  for (const p of patients) {
    const id = p.patient_id;

    const bp   = scoreBP(p.blood_pressure);
    const temp = scoreTemp(p.temperature);
    const age  = scoreAge(p.age);

    const total = bp.score + temp.score + age.score;

    if (total >= 4)                                highRisk.push(id);
    if (hasFever(p.temperature))                   feverPatients.push(id);
    if (bp.invalid || temp.invalid || age.invalid) dataQualityIssues.push(id);

    // Verbose log per patient
    const flags = [
      bp.invalid   ? "BP_INVALID"   : `BP=${bp.score}`,
      temp.invalid ? "TEMP_INVALID" : `TEMP=${temp.score}`,
      age.invalid  ? "AGE_INVALID"  : `AGE=${age.score}`,
    ];
    console.log(`  ${id}: [${flags.join(", ")}] total=${total}`);
  }

  console.log("\n=== SUMMARY ===");
  console.log(`High-risk patients (score ≥4): ${highRisk.length}`);
  console.log(highRisk.join(", ") || "(none)");
  console.log(`\nFever patients (temp ≥99.6°F): ${feverPatients.length}`);
  console.log(feverPatients.join(", ") || "(none)");
  console.log(`\nData quality issues: ${dataQualityIssues.length}`);
  console.log(dataQualityIssues.join(", ") || "(none)");

  console.log("\n=== SUBMITTING ===");
  const submitRes = await fetchWithRetry(`${BASE_URL}/submit-assessment`, {
    method: "POST",
    headers: {
      "x-api-key": API_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      high_risk_patients: highRisk,
      fever_patients: feverPatients,
      data_quality_issues: dataQualityIssues,
    }),
  });

  const result = await submitRes.json();
  console.log("\n=== RESULT ===");
  console.log(JSON.stringify(result, null, 2));

  // Show feedback
  if (result.results?.feedback) {
    const fb = result.results.feedback;
    console.log("\n--- Strengths ---");
    (fb.strengths || []).forEach(s => console.log(s));
    console.log("--- Issues ---");
    (fb.issues || []).forEach(s => console.log(s));
  }
}

main().catch(err => {
  console.error("Fatal error:", err);
  process.exit(1);
});
