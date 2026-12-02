import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Award, Check, ChevronLeft, Copy, Download, Eye, PartyPopper, ShieldCheck } from "lucide-react";
import { fmtDate, plural, useMyCertificates, usePaths } from "@/lib/api";
import { mediaUrl, supabase } from "@/lib/supabase";
import { Loading, PageTitle, Wordmark } from "@/components/Shell";

/** Every certificate the learner has earned (Learner PRD 06.7). */
export function CertificateList() {
  const certs = useMyCertificates();
  const paths = usePaths();
  if (certs.isLoading || paths.isLoading) return <Loading />;
  const list = certs.data ?? [];
  const title = (pid: string) => paths.data?.find((p) => p.id === pid)?.title ?? "Learning path";
  return (
    <>
      <PageTitle eyebrow="Achievements" title="Certificates" sub="Every learning path you complete earns a verifiable Certificate of Completion." />
      <div className="card mb-5 flex items-center gap-3 p-4">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-accent-bg text-accent-soft"><Award size={18} /></span>
        {list.length ? (
          <div><p className="font-bold">{plural(list.length, "certificate")} earned</p><p className="text-sm text-muted">Open any certificate to download a PDF or share its verification link.</p></div>
        ) : (
          <div>
            <p className="font-bold">No certificates yet</p>
            <p className="text-sm text-muted">Finish every course in a learning path, then pass its final assessment if it has one. Your certificate is issued straight away and appears here.</p>
          </div>
        )}
      </div>
      {list.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {list.map((c) => (
            <div key={c.id} className="card overflow-hidden">
              <Link to={`/certificates/${c.code}`} className="flex h-24 bg-gradient-to-r from-white to-[#fbf3ee]" aria-label={`Open the certificate for ${title(c.path_id)}`}>
                <span className="auth-stripes w-1/4 bg-[#d4502a]" />
                <span className="flex flex-1 flex-col justify-center px-4">
                  <span className="text-[9px] font-bold uppercase tracking-[0.25em] text-[#b8471f]">Certificate</span>
                  <span className="truncate font-bold text-[#1c1917]">{title(c.path_id)}</span>
                </span>
              </Link>
              <div className="p-4">
                <p className="font-bold">{title(c.path_id)}</p>
                <p className="text-sm text-muted">Awarded {fmtDate(c.issued_at)}{c.score != null ? ` · Assessment ${c.score}%` : ""}</p>
                <p className="num text-xs text-faint">{c.code}</p>
                <div className="mt-3 flex gap-2">
                  <Link to={`/certificates/${c.code}`} className="btn-primary flex-1"><Eye size={14} />Open</Link>
                  <Link to={`/certificates/${c.code}?pdf=1`} className="btn flex-1"><Download size={14} />PDF</Link>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      <Link to="/certificates/sample" className="btn-ghost mt-4"><Eye size={14} />See a sample certificate</Link>
    </>
  );
}

interface CertData {
  code: string; issued_at: string; score: number | null; learner: string; path: string; academy: string;
  signer_name: string | null; signer_title: string | null; signature_path: string | null; courses?: string[];
}

const SAMPLE: CertData = {
  code: "MA-XXXX-XXXX", issued_at: new Date().toISOString(), score: 92, learner: "Your Name", path: "Learning path",
  academy: "MadeEA Academy", signer_name: null, signer_title: "Academy Director", signature_path: null, courses: ["First course", "Second course"],
};

/** One certificate (Learner PRD 06.8). "Download PDF" prints it on one landscape page. */
export function CertificateView() {
  const { code } = useParams();
  const [sp] = useSearchParams();
  const fresh = sp.get("new") === "1";
  const sample = code?.toLowerCase() === "sample";
  const [copied, setCopied] = useState(false);
  const q = useQuery({
    queryKey: ["cert", code],
    enabled: !sample,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("acad_certificate", { p_code: code });
      if (error) throw error;
      return data as CertData | null;
    },
  });
  const c = sample ? SAMPLE : q.data;
  // ?pdf=1 from the list's PDF button: open the print dialog once it has drawn.
  useEffect(() => {
    if (sp.get("pdf") === "1" && c) { const t = setTimeout(() => window.print(), 400); return () => clearTimeout(t); }
  }, [sp, c]);
  if (!sample && q.isLoading) return <Loading />;
  if (!c) return <p className="py-16 text-center text-muted">Certificate not found.</p>;
  // SI-4.4: the verification link is printed on every certificate and its PDF.
  const verifyUrl = `${window.location.origin}/verify/${c.code}`;
  const verifyShown = verifyUrl.replace(/^https?:\/\//, "");
  const copy = async () => {
    try { await navigator.clipboard.writeText(verifyUrl); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { window.prompt("Copy this link:", verifyUrl); }
  };

  return (
    <>
      {fresh && (
        <div className="no-print mb-5 rounded-xl border border-good/30 bg-good/10 p-5 text-center">
          <PartyPopper size={30} className="mx-auto mb-2 text-good" />
          <p className="text-xl font-extrabold">Congratulations, you earned your certificate!</p>
          <p className="mt-1 text-sm text-muted">{c.path} · {fmtDate(c.issued_at)}. Download it as a PDF, or share the verification link so anyone can check it.</p>
        </div>
      )}
      <div className="no-print mb-4 flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <p className="eyebrow mb-1">{sample ? "Sample certificate" : "Certificate of completion"}</p>
          <h1 className="text-2xl font-extrabold">{c.path}</h1>
          {!sample && <p className="text-sm text-muted">Awarded to <b className="text-text">{c.learner}</b> · Verification <span className="num">{c.code}</span></p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Link to="/certificates" className="btn-ghost"><ChevronLeft size={15} />All certificates</Link>
          {!sample && <button className="btn" onClick={copy}>{copied ? <><Check size={14} />Copied</> : <><Copy size={14} />Copy verification link</>}</button>}
          {!sample && <Link to={`/verify/${c.code}`} className="btn hidden sm:inline-flex"><ShieldCheck size={14} />Verify</Link>}
          {!sample && <button className="btn-primary" onClick={() => window.print()}><Download size={14} />Download PDF</button>}
        </div>
      </div>

      <Certificate c={c} verifyShown={verifyShown} sample={sample} />
      {!sample && <p className="no-print mt-3 text-center text-xs text-faint">Anyone can confirm this certificate at <span className="num">{verifyShown}</span></p>}
    </>
  );
}

function Certificate({ c, verifyShown, sample }: { c: CertData; verifyShown: string; sample: boolean }) {
  const sig = mediaUrl(c.signature_path);
  return (
    <div className="cert mx-auto flex w-full max-w-4xl flex-col overflow-hidden rounded-xl bg-white text-[#1c1917] shadow-lg sm:aspect-[1.414] sm:flex-row print:aspect-auto print:h-[100vh] print:max-w-none print:rounded-none print:shadow-none">
      <div className="auth-stripes relative flex shrink-0 items-center justify-between bg-[#d4502a] p-5 sm:w-[28%] sm:flex-col sm:items-start sm:p-6">
        <Wordmark light />
        <p className="hidden text-[10px] font-semibold tracking-[0.3em] text-white/70 sm:block sm:[writing-mode:vertical-rl] sm:rotate-180">CERTIFICATE · {c.code}</p>
        <span className="grid h-14 w-14 place-items-center rounded-full border-4 border-white/80 bg-[#c2441f] text-xl font-extrabold text-white shadow sm:h-20 sm:w-20 sm:text-2xl">M</span>
      </div>
      <div className="relative flex flex-1 flex-col justify-between gap-5 bg-gradient-to-br from-white to-[#fbf3ee] p-6 sm:p-[5%]">
        {sample && <span className="absolute right-4 top-4 rounded-full bg-[#fbede6] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#b8471f]">Sample</span>}
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.3em] text-[#d4502a]">Certificate of completion</p>
          <p className="mt-2 text-sm text-[#6b6560]">This is to certify that</p>
          <p className="mt-1 border-b border-[#e7e4e1] pb-2 font-serif text-3xl font-bold italic sm:text-4xl">{c.learner}</p>
          <p className="mt-3 text-sm text-[#6b6560]">has successfully completed the learning path</p>
          <p className="mt-1 text-xl font-bold">{c.path}</p>
        </div>
        <div className="grid grid-cols-1 gap-3 border-y border-[#e7e4e1] py-3 text-xs sm:grid-cols-3">
          <div><p className="text-[9px] font-bold uppercase tracking-wider text-[#78716c]">Courses completed</p>{(c.courses ?? []).map((t) => <p key={t} className="font-semibold">{t}</p>)}</div>
          <div><p className="text-[9px] font-bold uppercase tracking-wider text-[#78716c]">Final assessment</p><p className="font-semibold">{c.score != null ? `${c.score}%` : "Not required"}</p></div>
          <div><p className="text-[9px] font-bold uppercase tracking-wider text-[#78716c]">Date awarded</p><p className="font-semibold">{fmtDate(c.issued_at)}</p></div>
        </div>
        <div className="flex items-end justify-between gap-6 text-sm">
          <div className="min-w-0 flex-1">
            {sig ? <img src={sig} alt="Signature" className="h-12 object-contain" /> : <p className="font-serif text-lg italic">{c.signer_name ?? c.academy}</p>}
            <div className="border-t border-[#1c1917] pt-1">
              <p className="font-semibold">{c.signer_name ?? c.academy}</p>
              <p className="text-[10px] uppercase tracking-wider text-[#78716c]">{c.signer_title ?? "Academy Director"}</p>
            </div>
          </div>
          <div className="w-32 shrink-0">
            <p className="font-serif">{fmtDate(c.issued_at)}</p>
            <div className="border-t border-[#1c1917] pt-1 text-[10px] uppercase tracking-wider text-[#78716c]">Date</div>
          </div>
        </div>
        <p className="font-mono text-[10px] text-[#78716c]">Verification ID <b>{c.code}</b> · Issued by {c.academy}{sample ? "" : ` · ${verifyShown}`}</p>
      </div>
    </div>
  );
}
