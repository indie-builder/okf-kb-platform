import { ExternalLink, FileCheck2, Link2, X } from "lucide-react";
import type { KbReadResponse } from "../types";
import { MarkdownView } from "./MarkdownView";

interface ProvenanceDrawerProps {
  loading: boolean;
  error: string | null;
  data: KbReadResponse | null;
  onClose: () => void;
  onOpenInWiki: (kbId: string, page: string, section?: string) => void;
}

export function ProvenanceDrawer({
  loading,
  error,
  data,
  onClose,
  onOpenInWiki,
}: ProvenanceDrawerProps) {
  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside
        className="drawer-panel drawer-wide"
        onClick={(e) => e.stopPropagation()}
        aria-label="Section reader and provenance"
      >
        <div className="drawer-header">
          <div className="drawer-title-group">
            <h2 className="drawer-title">
              {data?.title ?? data?.page ?? "Section provenance"}
            </h2>
            {data && (
              <span className="mono-subtext">
                {data.page}
                {data.sections[0]?.section
                  ? `#${data.sections[0].section}`
                  : ""}
              </span>
            )}
          </div>
          <div className="drawer-actions">
            {data && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  onOpenInWiki(data.kbId, data.page, data.sections[0]?.section);
                  onClose();
                }}
              >
                <ExternalLink size={14} />
                Open in Wiki
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              onClick={onClose}
              aria-label="Close drawer"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="drawer-body">
          {loading && (
            <div className="empty-state">
              Loading full section and provenance...
            </div>
          )}
          {error && <div className="alert alert-error">{error}</div>}
          {!loading && !error && data && (
            <>
              <div className="provenance-sections">
                {data.sections.map((sec) => (
                  <section
                    key={sec.section}
                    className="provenance-section-block"
                  >
                    <div className="section-anchor-row">
                      <h3 className="subsection-heading">
                        {sec.heading ?? sec.section}
                      </h3>
                      <code className="inline-code">#{sec.section}</code>
                    </div>
                    <MarkdownView
                      markdown={sec.content}
                      currentPath={data.page}
                      compact
                      onNavigateWiki={(page, section) => {
                        onOpenInWiki(data.kbId, page, section);
                        onClose();
                      }}
                    />
                  </section>
                ))}
              </div>

              {data.provenance && (
                <div className="provenance-panel">
                  <div className="provenance-block">
                    <div className="provenance-block-head">
                      <Link2 size={14} />
                      <span>
                        OKF Sources ({data.provenance.sources.length})
                      </span>
                    </div>
                    {data.provenance.sources.length === 0 ? (
                      <p className="muted-copy">
                        No source entries declared on this page.
                      </p>
                    ) : (
                      <ul className="provenance-list">
                        {data.provenance.sources.map((src, idx) => (
                          <li
                            key={`${src.resource}-${idx}`}
                            className="provenance-item"
                          >
                            <code className="inline-code">{src.resource}</code>
                            {src.label && (
                              <span className="muted-copy">{src.label}</span>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div className="provenance-block">
                    <div className="provenance-block-head">
                      <FileCheck2 size={14} />
                      <span>
                        Grounded Claims ({data.provenance.claims.length})
                      </span>
                    </div>
                    {data.provenance.claims.length === 0 ? (
                      <p className="muted-copy">
                        No grounded claims linked to this page yet.
                      </p>
                    ) : (
                      <ul className="provenance-list">
                        {data.provenance.claims.map((claim) => (
                          <li key={claim.id} className="claim-card">
                            <div className="claim-card-head">
                              <code className="inline-code">{claim.id}</code>
                              <span className="status-pill status-ok">
                                Grounded
                              </span>
                            </div>
                            {claim.statement && (
                              <p className="claim-statement">
                                {claim.statement}
                              </p>
                            )}
                            <div className="evidence-list">
                              {claim.evidence.map((ev, i) => (
                                <span
                                  key={`${ev.resource}-${i}`}
                                  className="evidence-ref"
                                  title={`Version: ${ev.version}`}
                                >
                                  {ev.resource}
                                </span>
                              ))}
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
