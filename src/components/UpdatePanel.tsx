import { useCallback, useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { APP_BUILD, APP_VERSION } from '../version';
import { fetchUpdateManifest, getUpdateLink, isNewerRelease, UpdateCheckError,
  type UpdateManifest, type UpdatePlatform } from '../core/updates';
import '../updates.css';

export interface UpdatePanelProps { recording: boolean }
type CheckState = { phase: 'idle' | 'checking' | 'checked' | 'error'; manifest?: UpdateManifest; message?: string; checkedAt?: number };
const labels: Record<UpdatePlatform, string> = { windows: 'Windows', android: 'Android', ios: 'iOS' };
function installedPlatform(): UpdatePlatform | null {
  const platform = Capacitor.getPlatform();
  if (platform === 'android' || platform === 'ios') return platform;
  return typeof window !== 'undefined' && 'lambdaDesktop' in window && Boolean(window.lambdaDesktop) ? 'windows' : null;
}

export default function UpdatePanel({ recording }: UpdatePanelProps) {
  const platform = installedPlatform();
  const [state, setState] = useState<CheckState>({ phase: 'idle' });
  const [hint, setHint] = useState('');
  const request = useRef<{ id: number; controller: AbortController } | null>(null);
  const generation = useRef(0);
  const check = useCallback(async (manual: boolean) => {
    request.current?.controller.abort();
    const id = ++generation.current;
    const controller = new AbortController();
    request.current = { id, controller };
    setHint(''); setState({ phase: 'checking' });
    try {
      const manifest = await fetchUpdateManifest({ signal: controller.signal });
      if (generation.current === id && !controller.signal.aborted) setState({ phase: 'checked', manifest, checkedAt: Date.now() });
    } catch (error) {
      if (generation.current !== id || controller.signal.aborted) return;
      setState(manual ? { phase: 'error', message: error instanceof UpdateCheckError ? error.message : 'Die Update-Prüfung ist momentan nicht möglich.' } : { phase: 'idle' });
    } finally { if (request.current?.id === id) request.current = null; }
  }, []);
  useEffect(() => {
    void check(false);
    return () => { generation.current++; request.current?.controller.abort(); request.current = null; };
  }, [check]);

  const candidate = platform ? state.manifest?.platforms[platform] : undefined;
  const newer = Boolean(candidate && isNewerRelease(candidate, { version: APP_VERSION, build: APP_BUILD }));
  const portable = platform === 'windows' && window.lambdaDesktop?.distribution === 'portable';
  const link = newer && platform && candidate ? getUpdateLink(platform, candidate, portable) : null;
  const download = portable && candidate?.portable ? candidate.portable : candidate;
  let status = 'Du kannst jederzeit nach einer neuen Version suchen.';
  if (!platform) status = 'Updates sind für die installierte Windows-, Android- oder iOS-App vorgesehen.';
  else if (state.phase === 'checking') status = 'Suche nach einer neuen Version …';
  else if (state.phase === 'error') status = state.message!;
  else if (state.phase === 'checked') status = !candidate ? `Für ${labels[platform]} ist noch kein Update bereitgestellt.`
    : newer ? 'Eine neue Version ist verfügbar.' : 'Du verwendest die aktuelle Version.';

  return <section className="panel updates-panel" aria-labelledby="updates-title">
    <div className="updates-header"><div><span className="updates-eyebrow">APP-UPDATES</span><h2 id="updates-title">Immer auf dem neuesten Stand</h2></div>
      <span className="updates-installed">Version {APP_VERSION}<small>Build {APP_BUILD}{platform ? ` · ${labels[platform]}` : ''}</small></span></div>
    <div className="updates-check"><p role="status" aria-live="polite">{status}</p>
      <button type="button" className="secondary" disabled={state.phase === 'checking'} onClick={() => void check(true)}>
        {state.phase === 'checking' ? 'Prüfe …' : 'Nach Updates suchen'}</button></div>
    {newer && candidate && platform && link && <div className="updates-release">
      <div className="updates-release-heading"><strong>Version {candidate.version} <span>· Build {candidate.build}</span></strong>
        <small>{new Date(candidate.publishedAt).toLocaleDateString('de-DE')} · {((download?.bytes ?? candidate.bytes) / 1048576).toLocaleString('de-DE', { maximumFractionDigits: 1 })} MB</small></div>
      {candidate.releaseNotes && <p className="updates-notes">{candidate.releaseNotes}</p>}
      {recording ? <button type="button" className="updates-download" aria-disabled="true"
        onClick={() => setHint('Stoppe zuerst die Aufzeichnung, bevor du das Update öffnest.')}>
        {platform === 'ios' ? 'Download via AltStore Classic' : 'Update herunterladen'} <span aria-hidden="true">↗</span></button>
        : <a className="updates-download" href={link} target="_blank" rel="noopener noreferrer" onClick={() => setHint('')}>
          {platform === 'ios' ? 'Download via AltStore Classic' : 'Update herunterladen'} <span aria-hidden="true">↗</span></a>}
      <p className="updates-install-note">{platform === 'ios'
        ? 'Die Installation erfolgt über AltStore Classic mit deiner persönlichen Apple-ID-Signierung.'
        : platform === 'windows' ? portable
          ? 'App schließen und die bisherige portable EXE durch die neue Datei ersetzen. Dein Messarchiv bleibt im Benutzerprofil.'
          : 'App schließen und das heruntergeladene Setup ausführen. Dein Messarchiv bleibt im Benutzerprofil.'
          : 'Öffne die heruntergeladene APK und bestätige das Update auf deinem Gerät.'}</p>
    </div>}
    {hint && <p className="updates-hint" role="status">{hint}</p>}
    {state.checkedAt && <p className="updates-last-check">Zuletzt geprüft: {new Date(state.checkedAt).toLocaleString('de-DE')}</p>}
  </section>;
}
