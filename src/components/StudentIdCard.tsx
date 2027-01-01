import React, { useState } from 'react';
import { InstitutionSettings, Student } from '../types';
import { SchoolLogo } from './SchoolLogo';
import { RotateCw, ShieldCheck } from 'lucide-react';

interface Props {
  student: Partial<Student> & {
    fullName?: string;
    matricNumber?: string;
    programmeName?: string;
    departmentName?: string;
    level?: string;
    photoUrl?: string;
  };
  settings?: InstitutionSettings | null;
  registrarDisplayName?: string;
  rectorDisplayName?: string;
  forceSide?: 'front' | 'back';
  interactive?: boolean;
  className?: string;
}

const renderCmsContent = (content: string, textClass: string) => {
  return content.split('\n').map((line, index) => {
    if (!line.trim()) {
      return <div key={index} className="h-1.5" />;
    }

    const isBullet = /^\s*-\s+/.test(line);
    const cleanLine = isBullet ? line.replace(/^\s*-\s+/, '') : line;

    const parts = cleanLine.split(/(\*\*.*?\*\*)/g);

    const formatted = parts.map((part, partIndex) => {
      if (part.startsWith('**') && part.endsWith('**')) {
        return (
          <strong key={partIndex} className="font-black text-inherit">
            {part.slice(2, -2)}
          </strong>
        );
      }
      return <React.Fragment key={partIndex}>{part}</React.Fragment>;
    });

    return (
      <div
        key={index}
        className={`${textClass} ${
          isBullet ? 'flex items-start gap-1.5 pl-1' : ''
        }`}
      >
        {isBullet && (
          <span className="text-amber-400 font-black shrink-0">•</span>
        )}
        <span className="min-w-0 break-words">{formatted}</span>
      </div>
    );
  });
};

export const StudentIdCard: React.FC<Props> = ({
  student,
  settings,
  registrarDisplayName,
  rectorDisplayName,
  forceSide,
  interactive = true,
  className = '',
}) => {
  const [isFlipped, setIsFlipped] = useState(false);
  const flipped = forceSide ? forceSide === 'back' : isFlipped;

  const template = settings?.studentIdCardTemplate || '';
  const splitMarker = 'This card is the official property of';
  const splitAt = template.indexOf(splitMarker);

  const frontContent = (
    splitAt >= 0 ? template.slice(0, splitAt) : template
  ).trim();

  const backContent = (
    splitAt >= 0 ? template.slice(splitAt) : ''
  ).trim();

  const placeholders: Record<string, string> = {
    fullName: String(student.fullName || ''),
    matricNumber: String(student.matricNumber || ''),
    programmeName: String(student.programmeName || ''),
    departmentName: String(student.departmentName || ''),
    session: String(settings?.currentSession || ''),
    schoolName: String(settings?.institutionName || ''),
  };

  const resolveTemplate = (content: string) =>
    content.replace(
      /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g,
      (_match, key: string) => placeholders[key] ?? ''
    );

  const registrarSignature = settings?.studentIdCardRegistrarSignatureUrl;
  const rectorSignature = settings?.studentIdCardRectorSignatureUrl;
  const schoolStamp = settings?.studentIdCardSchoolStampUrl;

  const registrarName =
    settings?.studentIdCardRegistrarName?.trim() ||
    registrarDisplayName?.trim();

  const registrarTitle = settings?.studentIdCardRegistrarTitle?.trim();

  const rectorName =
    settings?.studentIdCardRectorName?.trim() ||
    rectorDisplayName?.trim();

  const rectorTitle = settings?.studentIdCardRectorTitle?.trim();

  const footer = settings?.studentIdCardFooter?.trim() || '';
  return (
    <div className={`w-full max-w-[520px] mx-auto ${className}`}>
      {interactive && !forceSide && (
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3 text-xs text-slate-500 dark:text-slate-400">
          <span className="font-semibold tracking-wider">
            {flipped ? 'CARD BACK' : 'CARD FRONT'}
          </span>

          <button
            type="button"
            onClick={() => setIsFlipped(previous => !previous)}
            className="inline-flex items-center gap-2 rounded-full border border-emerald-200 dark:border-emerald-800 px-3 py-2 font-bold text-emerald-800 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950 cursor-pointer"
          >
            <RotateCw className="w-4 h-4" />
            Flip ID Card
          </button>
        </div>
      )}

      <div
        onClick={() => {
          if (interactive && !forceSide) {
            setIsFlipped(previous => !previous);
          }
        }}
        role={interactive && !forceSide ? 'button' : undefined}
        aria-label="Student identity card. Activate to flip sides."
        tabIndex={interactive && !forceSide ? 0 : undefined}
        onKeyDown={event => {
          if (
            interactive &&
            !forceSide &&
            (event.key === 'Enter' || event.key === ' ')
          ) {
            event.preventDefault();
            setIsFlipped(previous => !previous);
          }
        }}
        style={{ perspective: '1400px' }}
        className={`w-full aspect-[1.586/1] ${
          interactive && !forceSide ? 'cursor-pointer' : ''
        }`}
      >
        <div
          className="relative w-full h-full"
          style={{
            transformStyle: 'preserve-3d',
            transition: 'transform 0.65s cubic-bezier(0.22, 1, 0.36, 1)',
            transform:
              interactive && !forceSide && flipped
                ? 'rotateY(180deg)'
                : 'rotateY(0deg)',
          }}
        >
          {/* FRONT */}
          <div
            style={{
              backfaceVisibility: 'hidden',
              WebkitBackfaceVisibility: 'hidden',
              display: forceSide === 'back' ? 'none' : undefined,
            }}
            className="absolute inset-0 overflow-hidden rounded-2xl border border-emerald-700 bg-gradient-to-br from-emerald-950 via-emerald-900 to-slate-950 text-white shadow-2xl flex flex-col"
          >
            <div className="absolute -right-12 -bottom-16 opacity-[0.08] pointer-events-none">
              <SchoolLogo size={240} variant="watermark" settingsOverride={settings as unknown as Record<string, any>} />
            </div>

            <div className="relative z-10 flex items-center gap-3 px-4 py-3 border-b border-white/15 bg-black/10">
              <div className="w-12 h-12 shrink-0 rounded-xl bg-white p-1.5 flex items-center justify-center shadow-md">
                <SchoolLogo size={40} settingsOverride={settings as unknown as Record<string, any>} />
              </div>

              <div
                className="min-w-0 flex-1 flex flex-col justify-center text-center"
                style={{ textAlign: 'center' }}
              >
                {settings?.studentIdCardHeader?.trim() ? (
                  <div
                    className="text-[10px] sm:text-[12px] font-black uppercase tracking-wide text-white leading-snug whitespace-pre-line" data-studio-section="frontHeader"
                    style={{ textAlign: 'center', whiteSpace: 'pre-line' }}
                  >
                    {settings.studentIdCardHeader.trim()}
                  </div>
                ) : (
                  <>
                    {settings?.institutionName?.trim() && (
                      <div
                        className="text-[10px] sm:text-[12px] font-black uppercase tracking-wide text-white leading-snug"
                        style={{ textAlign: 'center' }}
                      >
                        {settings.institutionName}
                      </div>
                    )}
                    {settings?.shortName?.trim() && (
                      <div
                        className="text-[9px] sm:text-[10px] font-bold tracking-wide text-amber-300 leading-tight mt-1"
                        style={{ textAlign: 'center' }}
                      >
                        {settings.shortName}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>

            <div className="relative z-10 flex-1 min-h-0 flex items-center gap-3 sm:gap-5 px-4 py-3">
              {student.photoUrl && (
                <div className="w-[27%] max-w-[112px] aspect-[3/4] shrink-0 overflow-hidden rounded-xl border-2 border-amber-400 bg-white shadow-lg">
                  <img
                    src={student.photoUrl}
                    alt={student.fullName || 'Student photograph'}
                    className="w-full h-full object-cover"
                  />
                </div>
              )}

              <div className="flex-1 min-w-0 max-h-full overflow-y-auto pr-1">
                {frontContent && (
                  <div className="text-emerald-50" data-studio-section="body">
                    {renderCmsContent(
                      resolveTemplate(frontContent),
                      'text-[8px] sm:text-[10px] leading-relaxed'
                    )}
                  </div>
                )}
              </div>
            </div>

            {(registrarSignature || registrarName || registrarTitle) && (
              <div className="relative z-10 flex items-center justify-end gap-2 px-4 py-2 border-t border-white/20 bg-black/15" data-studio-section="signer-studentIdCardRegistrarSignatureUrl">
                {registrarSignature && (
                  <img
                    src={registrarSignature}
                    alt="Registrar signature"
                    className="h-7 max-w-24 object-contain"
                  />
                )}
                <div className="text-right min-w-0">
                  {registrarName && (
                    <div className="text-[8px] font-bold text-white">
                      {registrarName}
                    </div>
                  )}
                  {registrarTitle && (
                    <div className="text-[8px] uppercase tracking-wider text-emerald-200">
                      {registrarTitle}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* BACK */}
          <div
            style={{
              backfaceVisibility: 'hidden',
              WebkitBackfaceVisibility: 'hidden',
              transform: forceSide ? 'none' : 'rotateY(180deg)',
              display: forceSide === 'front' ? 'none' : undefined,
            }}
            className="absolute inset-0 overflow-hidden rounded-2xl border border-emerald-200 bg-gradient-to-br from-white via-white to-emerald-50 text-slate-900 shadow-2xl flex flex-col"
          >
            <div className="absolute -right-10 -bottom-12 opacity-[0.045] pointer-events-none">
              <SchoolLogo size={220} variant="watermark" settingsOverride={settings as unknown as Record<string, any>} />
            </div>

            <div className="relative z-10 flex items-center justify-between gap-2 bg-emerald-950 text-white px-4 py-3 border-b border-amber-400/40">
              {(settings?.studentIdCardBackHeader?.trim() || settings?.shortName?.trim()) ? (
                <div className="text-[9px] sm:text-[11px] font-black tracking-widest uppercase text-emerald-100" data-studio-section="backHeader">
                  {settings?.studentIdCardBackHeader?.trim() || settings?.shortName?.trim()}
                </div>
              ) : (
                <div />
              )}
              <ShieldCheck className="w-5 h-5 text-amber-400 shrink-0" />
            </div>

            <div className="relative z-10 flex-1 min-h-0 px-4 py-3 flex flex-col">
              <div className="flex-1 min-h-0 overflow-y-auto">
                {schoolStamp && (
                  <div className="float-right ml-3 mb-2 p-1 rounded-xl border border-emerald-100 bg-white/80 shadow-sm" data-studio-section="stamp">
                    <img
                      src={schoolStamp}
                      alt="Official school stamp"
                      className="w-16 h-16 object-contain"
                    />
                  </div>
                )}

                {backContent && (
                  <div className="text-slate-700" data-studio-section="body">
                    {renderCmsContent(
                      resolveTemplate(backContent),
                      'text-[8px] sm:text-[10px] leading-relaxed'
                    )}
                  </div>
                )}

                {footer && (
                  <div className="clear-both mt-3 pt-2 border-t border-emerald-200 text-slate-600" data-studio-section="footer">
                    {renderCmsContent(
                      resolveTemplate(footer),
                      'text-[7px] sm:text-[9px] leading-relaxed'
                    )}
                  </div>
                )}
              </div>
            </div>

            {(rectorSignature || rectorName || rectorTitle) && (
              <div className="relative z-10 flex items-center justify-end gap-2 px-4 py-2 border-t border-emerald-200 bg-white/80" data-studio-section="signer-studentIdCardRectorSignatureUrl">
                {rectorSignature && (
                  <img
                    src={rectorSignature}
                    alt="Rector signature"
                    className="h-7 max-w-24 object-contain"
                  />
                )}
                <div className="text-right min-w-0">
                  {rectorName && (
                    <div className="text-[8px] font-bold text-slate-800">
                      {rectorName}
                    </div>
                  )}
                  {rectorTitle && (
                    <div className="text-[8px] uppercase tracking-wider font-bold text-slate-600">
                      {rectorTitle}
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="h-1.5 bg-gradient-to-r from-emerald-950 via-amber-400 to-emerald-950" />
          </div>
        </div>
      </div>
    </div>
  );
};



