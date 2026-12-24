"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "next-auth/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { providerKeySchema, providerIds, providers, type Provider } from "@/lib/ai/providers";

interface State {
  connections: { provider: Provider; model: string; verifiedAt: string | null }[];
  prefs: { activeProvider: Provider | null; personalOnly: boolean; fallbackConsent: boolean } | null;
}
const endpoint = "/api/seeker/ai-providers";

/* Only server-returned connection metadata goes into Query. */
async function load(): Promise<State> {
  const res = await fetch(endpoint, { cache: "no-store" });
  if (!res.ok) throw new Error("Unable to load connections.");
  return res.json();
}

/* Keep the key in an uncontrolled password field until explicit verification. */
export function AIProviderSection() {
  const { data: session } = useSession();
  const client = useQueryClient();
  const [editing, edit] = useState<Provider | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const { data, isError, refetch } = useQuery({
    queryKey: ["ai-providers", session?.user?.id],
    queryFn: load,
    enabled: !!session?.user?.id,
  });
  if (isError) return <Button onClick={() => refetch()}>Retry loading AI providers</Button>;
  if (!data) return <p>Loading connections…</p>;
  const { prefs, connections } = data;
  const active = prefs?.activeProvider;
  const personalOnly = !!prefs?.personalOnly;
  const consent = !!prefs?.fallbackConsent;

  /* Avoid putting credentials into the mutation cache or error reports. */
  async function save(method: string, body: object, test = false) {
    setBusy(true);
    setNotice("");
    try {
      const res = await fetch(endpoint + (test ? "/test" : ""), {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        setNotice((await res.json()).error);
        return;
      }
      setNotice(test ? "Connection verified." : "Settings saved.");
      edit(null);
    } catch {
      setNotice("Could not reach Hiretivo. Please try again.");
    } finally {
      await Promise.all([refetch(), client.invalidateQueries({ queryKey: ["generation-quota"] })]);
      setBusy(false);
    }
  }
  return (
    <section className="space-y-4 text-sm">
      <h2 className="text-xl font-semibold tracking-tight">AI Providers</h2>
      <p className="text-brand-foreground-muted">
        Connect a provider to keep generating when your included credits run out. Your provider receives your
        AI requests and may bill you for usage.
      </p>
      <fieldset disabled={busy} className="space-y-3">
        {providerIds.map((provider) => {
          const { name, link, models } = providers[provider];
          const saved = connections.find((c) => c.provider === provider);
          const open = editing === provider;
          return (
            <div key={provider} className="rounded-xl border border-brand-border p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="font-semibold">
                    {name}
                    {active === provider && " · Active"}
                  </h3>
                  <p className="break-all text-brand-foreground-muted">
                    {saved
                      ? (saved.verifiedAt ? "Connected" : "Reconnect required") + " · " + saved.model
                      : "Not connected"}
                  </p>
                </div>
                <Button
                  variant="secondary"
                  aria-expanded={open}
                  onClick={() => {
                    edit(open ? null : provider);
                    setNotice("");
                  }}
                >
                  {open ? "Close" : saved ? "Manage" : "Connect"}
                </Button>
              </div>
              {open && (
                <form
                  className="mt-4 space-y-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const form = new FormData(event.currentTarget);
                    const model = form.get("model");
                    const apiKey = String(form.get("key") || "").trim();
                    if ((apiKey || !saved) && !providerKeySchema.safeParse(apiKey).success) {
                      setNotice("Check your API key for missing characters or extra spaces.");
                      return;
                    }
                    event.currentTarget.reset();
                    void (apiKey
                      ? save("POST", { provider, model, apiKey })
                      : save("PATCH", { provider, model }));
                  }}
                >
                  <a href={link} target="_blank" rel="noreferrer" className="text-brand-primary underline">
                    Create a {name} API key
                  </a>
                  <label className="block">
                    {saved ? "Replace API key (leave blank to keep)" : "API key"}
                    <Input
                      name="key"
                      type="password"
                      autoComplete="off"
                      required={!saved}
                      minLength={10}
                      maxLength={512}
                    />
                  </label>
                  <label className="block">
                    Model
                    <select
                      name="model"
                      defaultValue={saved?.model ?? models[0]}
                      className="block h-10 w-full rounded-lg border border-brand-border bg-white px-2"
                    >
                      {models.map((m, i) => (
                        <option key={m} value={m}>
                          {m}
                          {!i ? " (recommended)" : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <Button type="submit" variant="primary">
                      {saved ? "Verify & Save" : "Verify & Connect"}
                    </Button>
                    {saved && (
                      <>
                        {active !== provider && saved.verifiedAt && (
                          <Button
                            type="button"
                            variant="secondary"
                            onClick={() => save("PATCH", { provider })}
                          >
                            Make active
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() => save("POST", { provider }, true)}
                        >
                          Test connection
                        </Button>
                        <Button
                          type="button"
                          variant="destructive"
                          onClick={() => save("DELETE", { provider })}
                        >
                          Disconnect
                        </Button>
                      </>
                    )}
                  </div>
                </form>
              )}
            </div>
          );
        })}
        <fieldset className="space-y-3">
          <legend className="font-semibold">Usage preference</legend>
          {[false, true].map((only) => (
            <label key={String(only)} className="flex items-start gap-2">
              <input
                type="radio"
                name="usage"
                checked={personalOnly === only}
                disabled={only && !active}
                onChange={() => save("PATCH", { personalOnly: only, fallbackConsent: false })}
              />
              {only ? "Always use my own API key" : "Use Hiretivo credits first"}
            </label>
          ))}
          {!personalOnly && (
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                disabled={!active}
                checked={consent}
                onChange={(e) => save("PATCH", { personalOnly: false, fallbackConsent: e.target.checked })}
              />
              Allow charges to {active ? providers[active].name : "my active provider"} when my monthly
              allowance or Hiretivo’s AI balance runs out.
            </label>
          )}
        </fieldset>
      </fieldset>
      <p role="status">{busy ? "Updating…" : notice}</p>
    </section>
  );
}
