import { EDITION } from "@bb/domain";
import type { SystemVersionResponse } from "@bb/server-contract";
import { Button } from "@bb/shared-ui/button";
import { Icon } from "@bb/shared-ui/icon";
import { SettingsSection } from "@bb/shared-ui/settings-section";
import { openUrlInExternalBrowser } from "@/lib/url-open-routing";

interface AboutSectionProps {
  systemVersion: SystemVersionResponse | undefined;
}

export function AboutSection({ systemVersion }: AboutSectionProps) {
  const release = systemVersion?.releaseTag ?? null;
  return (
    <SettingsSection title="About">
      <div className="flex flex-wrap items-center gap-3">
        <img
          src="/icon-192.png"
          alt=""
          className="size-10 shrink-0 rounded-lg"
        />
        <div className="min-w-0 flex-1 basis-48">
          <p className="text-sm font-medium text-foreground">{EDITION.name}</p>
          {systemVersion === undefined ? null : (
            <p className="mt-0.5 text-xs text-subtle-foreground">
              {`${release === null ? "Personal build" : `Release ${release}`}, based on bb ${systemVersion.currentVersion}`}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <AboutLink label="Project page" href={EDITION.url} />
          <AboutLink label="Original bb" href={EDITION.originalUrl} />
        </div>
      </div>
    </SettingsSection>
  );
}

function AboutLink({ label, href }: { label: string; href: string }) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-7 gap-1.5 px-2.5 text-xs"
      onClick={() => openUrlInExternalBrowser(href)}
    >
      {label}
      <Icon
        name="ExternalLink"
        className="size-3 shrink-0 text-muted-foreground"
      />
    </Button>
  );
}
