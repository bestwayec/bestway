import { ImageResponse } from "next/og";

export const alt = "BestWay — IELTS, Multi-Level (CEFR), SAT & General English CBT Exams";
export const size = {
  width: 1200,
  height: 630,
};
export const contentType = "image/png";

/**
 * Lightweight, 100% offline code-generated Open Graph card for BestWay (zero external assets/CDN fonts).
 */
export default async function OpenGraphImage({
  params,
}: {
  params: Promise<{ locale?: string }>;
}) {
  const { locale } = await params;
  const isUz = locale !== "en";

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "64px 72px",
          background: "linear-gradient(135deg, #070d0a 0%, #0d1912 58%, #09130d 100%)",
          color: "#f4f7f5",
          fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif",
          position: "relative",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
            <div
              style={{
                width: "18px",
                height: "18px",
                borderRadius: "9999px",
                background: "#22c55e",
              }}
            />
            <span
              style={{
                fontSize: "34px",
                fontWeight: 800,
                letterSpacing: "-0.03em",
                color: "#f4f7f5",
              }}
            >
              Best
              <span style={{ color: "#22c55e" }}>Way</span>
            </span>
          </div>
          <span
            style={{
              fontSize: "18px",
              fontWeight: 600,
              letterSpacing: "0.14em",
              textTransform: "uppercase",
              color: "#8ca094",
            }}
          >
            BESTWAYEC.UZ · SINCE 2007
          </span>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "20px", maxWidth: "960px" }}>
          <div
            style={{
              fontSize: "74px",
              fontWeight: 800,
              lineHeight: 1.02,
              letterSpacing: "-0.03em",
              display: "flex",
              flexWrap: "wrap",
              gap: "16px",
            }}
          >
            <span>Do your</span>
            <span style={{ color: "#22c55e" }}>best,</span>
            <span style={{ color: "#a6b5ac" }}>forget the rest.</span>
          </div>
          <div
            style={{
              fontSize: "26px",
              lineHeight: 1.4,
              color: "#b3c2b9",
              fontWeight: 500,
            }}
          >
            {isUz
              ? "Kompyuterda IELTS, Multi-Level (CEFR), Digital SAT va General English mock imtihonlar"
              : "Computer-based IELTS, Multi-Level (CEFR), Digital SAT & General English CBT Exams"}
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
          {["IELTS", "Multi-Level (CEFR)", "Digital SAT", "General English"].map((track) => (
            <div
              key={track}
              style={{
                padding: "10px 20px",
                borderRadius: "9999px",
                border: "1px solid #27392e",
                background: "#111a14",
                color: "#e8efea",
                fontSize: "20px",
                fontWeight: 700,
              }}
            >
              {track}
            </div>
          ))}
        </div>
      </div>
    ),
    {
      ...size,
    },
  );
}
