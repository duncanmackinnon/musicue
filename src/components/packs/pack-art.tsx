import { cn } from "@/lib/utils";

const patterns = {
  starter: ["left-[18%] top-[18%] size-16", "right-[16%] top-[34%] size-24", "left-[35%] bottom-[14%] size-20"],
  keys: ["left-[12%] top-[24%] h-28 w-12", "left-[36%] top-[18%] h-36 w-12", "right-[18%] top-[30%] h-24 w-12"],
  folk: ["left-[14%] top-[14%] size-24 rotate-45", "right-[12%] top-[24%] size-20 rotate-12", "left-[38%] bottom-[10%] size-16 -rotate-12"],
} as const;

export type PackPattern = keyof typeof patterns;

export function patternForPack(slug: string): PackPattern {
  if (slug === "demo-classics") return "starter";
  const score = [...slug].reduce((total, character) => total + character.codePointAt(0)!, 0);
  return (["starter", "keys", "folk"] as const)[score % 3];
}

export function PackArt({ pattern = "starter", className }: { pattern?: PackPattern; className?: string }) {
  return (
    <div className={cn("relative h-44 overflow-hidden bg-soft", className)} aria-hidden="true">
      <div className="stage-grid absolute inset-0" />
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_45%,rgb(79_225_176_/_16%),transparent_58%)]" />
      {patterns[pattern].map((position, index) => (
        <span
          key={position}
          className={cn(
            "absolute rounded-[1.4rem] border backdrop-blur-sm",
            position,
            index === 0 ? "border-primary/45 bg-primary/15" : index === 1 ? "border-info/35 bg-info/10" : "border-score/35 bg-score/10",
          )}
        />
      ))}
      <svg className="absolute inset-0 size-full" viewBox="0 0 400 180">
        <path d="M-20 137 C 70 44, 125 166, 214 72 S 348 38, 430 102" fill="none" stroke="#4fe1b0" strokeOpacity=".55" strokeWidth="3" strokeDasharray="7 9" />
      </svg>
    </div>
  );
}
