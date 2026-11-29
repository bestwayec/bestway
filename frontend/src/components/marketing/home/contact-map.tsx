import { useTranslations } from "next-intl";
import { MapPin } from "lucide-react";
import { LazyCenterMap } from "./lazy-map";
import { CENTER } from "@/lib/config";
import { cn } from "@/lib/utils";
import { BTN_OUTLINE, H2, WRAP } from "./styles";

/** Live map of the centre, right above the footer's phone / e-mail block (#contact). */
export function ContactMap() {
  const t = useTranslations("home.contact");
  const tm = useTranslations("marketing");
  return (
    <section aria-labelledby="map-title" className="border-t border-border">
      <div className={cn(WRAP, "py-20 min-[860px]:py-24")}>
        <div className="mb-10 flex flex-wrap items-end justify-between gap-6">
          <div>
            <p className="lbl-landing mb-4">{t("mapLabel")}</p>
            <h2 id="map-title" className={cn(H2, "max-w-[640px]")}>{t("mapTitle")}</h2>
          </div>
          <a href={CENTER.mapUrl} target="_blank" rel="noopener noreferrer" className={cn(BTN_OUTLINE, "gap-2")}>
            <MapPin className="size-5" aria-hidden />
            {t("directions")}
          </a>
        </div>
        <div className="relative h-[360px] overflow-hidden rounded-[22px] border border-border min-[860px]:h-[440px]">
          <LazyCenterMap
            regionLabel={tm("mapRegionLabel")}
            findUsLabel={tm("mapFindUs")}
            directionsLabel={tm("mapGetDirections")}
            callLabel={tm("mapCall")}
            recenterLabel={tm("mapRecenter")}
          />
        </div>
      </div>
    </section>
  );
}
