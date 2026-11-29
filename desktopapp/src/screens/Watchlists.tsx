import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../lib/api";
import { ErrorNote, VesselRow } from "./common";

export function Watchlists() {
  const qc = useQueryClient();
  const lists = useQuery({
    queryKey: ["watchlists"],
    queryFn: async () => (await api().GET("/v1/watchlists")).data,
  });
  const [open, setOpen] = useState<string | null>(null);
  const detail = useQuery({
    queryKey: ["watchlist", open],
    enabled: Boolean(open),
    queryFn: async () =>
      (
        await api().GET("/v1/watchlists/{watchlistId}", {
          params: { path: { watchlistId: open ?? "" } },
        })
      ).data,
  });
  const [name, setName] = useState("");
  const create = useMutation({
    mutationFn: async () => (await api().POST("/v1/watchlists", { body: { name } })).data,
    onSuccess: () => {
      setName("");
      qc.invalidateQueries({ queryKey: ["watchlists"] });
    },
  });
  return (
    <div style={{ maxWidth: 900 }}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) create.mutate();
        }}
        style={{ display: "flex", gap: 8 }}
      >
        <input
          className="field"
          placeholder="New watchlist name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-label="New watchlist name"
        />
        <button className="btn primary" type="submit" disabled={create.isPending}>
          Create
        </button>
      </form>
      <ErrorNote error={lists.error ?? create.error} />
      <ul style={{ padding: 0 }}>
        {(lists.data?.data ?? []).map((w) => (
          <li key={w.id} style={{ listStyle: "none", margin: "8px 0" }}>
            <button
              type="button"
              className="btn"
              onClick={() => setOpen(open === w.id ? null : w.id)}
              aria-expanded={open === w.id}
            >
              {w.name}
            </button>
            {open === w.id ? (
              <ul style={{ padding: 0, marginTop: 8 }}>
                {detail.data?.vessels?.length ? (
                  detail.data.vessels.map((v) => <VesselRow key={v.id} v={v} />)
                ) : (
                  <li className="cg-muted" style={{ listStyle: "none" }}>
                    No vessels yet.
                  </li>
                )}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
