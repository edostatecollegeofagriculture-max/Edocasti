import React, { useState } from 'react';
import { InstitutionSettings, Student } from '../types';
import { SchoolLogo } from './SchoolLogo';
import {
  RotateCw,
  ShieldCheck,
  Phone,
  UserCheck,
  MapPin,
} from 'lucide-react';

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

  const photo = student.photoUrl;
  const initials = (student.fullName || 'ST')
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((name) => name[0])
    .join('')
    .toUpperCase();

  const institutionName =
    settings?.institutionName ||
    'Edo State College of Agriculture, Science and Technology';

  const shortName = settings?.shortName || 'EDOCASTI';
  const matricNumber = student.matricNumber || 'NOT ASSIGNED';
  const session = settings?.currentSession || 'NOT SPECIFIED';

  return (
    <div className={`w-full max-w-[520px] mx-auto ${className}`}>
      {interactive && !forceSide && (
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3 text-xs text-slate-500 dark:text-slate-400">
          <span className="font-semibold">
            {flipped ? 'CARD BACK' : 'CARD FRONT'}
          </span>
          <button
            type="button"
            onClick={() => setIsFlipped((previous) => !previous)}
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
            setIsFlipped((previous) => !previous);
          }
        }}
        role={interactive && !forceSide ? 'button' : undefined}
        aria-label="Student identity card. Activate to flip sides."
        tabIndex={interactive && !forceSide ? 0 : undefined}
        onKeyDown={(event) => {
          if (
            interactive &&
            !forceSide &&
            (event.key === 'Enter' || event.key === ' ')
          ) {
            event.preventDefault();
            setIsFlipped((previous) => !previous);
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
            transform: interactive && !forceSide && flipped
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
              <SchoolLogo size={240} variant="watermark" />
            </div>

            <div className="relative z-10 flex items-center gap-3 px-4 py-3 border-b border-white/15 bg-black/10">
              <div className="w-12 h-12 shrink-0 rounded-xl bg-white p-1.5 flex items-center justify-center">
                <SchoolLogo size={40} />
              </div>

              <div className="min-w-0 flex-1">
                <div className="text-[11px] sm:text-sm font-black uppercase tracking-wide text-amber-300 leading-tight">
                  {shortName}
                </div>
                <div className="text-[8px] sm:text-[10px] text-emerald-100 leading-snug mt-1">
                  {institutionName}
                </div>
              </div>

              <div className="shrink-0 rounded-lg bg-amber-400 text-emerald-950 px-2.5 py-1.5 text-[9px] font-black uppercase tracking-wider">
                Student ID
              </div>
            </div>

            <div className="relative z-10 flex-1 min-h-0 flex items-center gap-3 sm:gap-5 px-4 py-3">
              <div className="w-[27%] max-w-[112px] aspect-[3/4] shrink-0 overflow-hidden rounded-xl border-2 border-amber-400 bg-white shadow-lg">
                {photo ? (
                  <img
                    src={photo}
                    alt={student.fullName || 'Student photograph'}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-3xl font-black text-emerald-900">
                    {initials}
                  </div>
                )}
              </div>

              <div className="flex-1 min-w-0 space-y-2">
                <div>
                  <div className="text-[8px] sm:text-[9px] uppercase tracking-[0.16em] text-emerald-300 font-bold">
                    Matriculation Number
                  </div>
                  <div className="text-xs sm:text-sm font-black font-mono text-amber-300 break-words">
                    {matricNumber}
                  </div>
                </div>

                <div>
                  <div className="text-[8px] uppercase tracking-wider text-emerald-300 font-bold">
                    Student Name
                  </div>
                  <div className="text-sm sm:text-lg font-black leading-tight break-words">
                    {student.fullName || 'Registered Student'}
                  </div>
                </div>

                <div>
                  <div className="text-[8px] uppercase tracking-wider text-emerald-300 font-bold">
                    Programme
                  </div>
                  <div className="text-[10px] sm:text-xs font-semibold leading-tight">
                    {student.programmeName || 'Not specified'}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 pt-1">
                  <div>
                    <div className="text-[8px] uppercase text-emerald-300 font-bold">
                      Level
                    </div>
                    <div className="text-[10px] sm:text-xs font-bold">
                      {student.level || 'Not specified'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[8px] uppercase text-emerald-300 font-bold">
                      Session
                    </div>
                    <div className="text-[10px] sm:text-xs font-bold">
                      {session}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="relative z-10 flex items-center justify-between gap-2 px-4 py-2 border-t border-white/20 bg-black/15">
              <div className="min-w-0">
                <div className="text-[8px] text-emerald-200 uppercase tracking-wider">
                  Department
                </div>
                <div className="text-[9px] sm:text-[10px] font-bold text-amber-300 truncate">
                  {student.departmentName || 'Academic Registry'}
                </div>
              </div>
              <div className="text-right shrink-0">
                {settings?.studentIdCardRegistrarSignatureUrl ? (
                  <img
                    src={settings.studentIdCardRegistrarSignatureUrl}
                    alt="Registrar signature"
                    className="h-5 max-w-24 object-contain ml-auto"
                  />
                ) : (
                  <div className="w-20 border-b border-emerald-200/70 mb-1" />
                )}
                <div className="text-[8px] font-bold text-white">
                  {registrarDisplayName?.trim() || 'Registrar not assigned'}
                </div>
                <div className="text-[8px] uppercase tracking-wider text-emerald-200">
                  {settings?.studentIdCardRegistrarTitle || 'College Registrar'}
                </div>
              </div>
            </div>
          </div>

          {/* BACK */}
          <div
            style={{
              backfaceVisibility: 'hidden',
              WebkitBackfaceVisibility: 'hidden',
              transform: forceSide ? 'none' : 'rotateY(180deg)',
              display: forceSide === 'front' ? 'none' : undefined,
            }}
            className="absolute inset-0 overflow-hidden rounded-2xl border border-slate-300 bg-gradient-to-br from-white to-emerald-50 text-slate-900 shadow-2xl flex flex-col"
          >
            <div className="flex items-center justify-between gap-2 bg-emerald-950 text-white px-4 py-3">
              <div className="text-[9px] sm:text-[11px] font-black tracking-widest uppercase">
                {shortName} Security Credential
              </div>
              <ShieldCheck className="w-5 h-5 text-amber-400 shrink-0" />
            </div>

            <div className="flex-1 min-h-0 px-4 py-3 flex flex-col justify-between">
              <div className="grid grid-cols-[1fr_auto] gap-3">
                <div className="min-w-0">
                  <div className="text-[9px] sm:text-[10px] font-black uppercase tracking-wider text-emerald-900 flex items-center gap-1.5 mb-2">
                    <ShieldCheck className="w-4 h-4" />
                    Cardholder Information
                  </div>

                  {settings?.studentIdCardTemplate?.trim() ? (
                    <div className="text-[7px] sm:text-[8px] leading-relaxed text-slate-600 whitespace-pre-line">
                      {settings.studentIdCardTemplate
                        .replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key) => ({
                          fullName: String(student.fullName || ''),
                          matricNumber: String(student.matricNumber || ''),
                          programmeName: String(student.programmeName || ''),
                          departmentName: String(student.departmentName || ''),
                          session: String(settings?.currentSession || ''),
                          schoolName: String(settings?.institutionName || ''),
                        })[key as 'fullName' | 'matricNumber' | 'programmeName' | 'departmentName' | 'session' | 'schoolName'] ?? '')
                        .replace(/\*\*(.*?)\*\*/g, '$1')}
                    </div>
                  ) : (
                    <p className="text-[9px] sm:text-[10px] leading-relaxed text-slate-600">
                      This identity card remains the property of{' '}
                      <strong>{shortName}</strong>. It must be presented when
                      requested by authorised college officials.
                    </p>
                  )}

                  <div className="mt-3 space-y-2 text-[9px] sm:text-[10px]">
                    <div className="flex gap-2 items-start">
                      <Phone className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                      <div className="min-w-0">
                        <div className="font-bold text-slate-500 uppercase text-[8px]">
                          Emergency Contact
                        </div>
                        <div className="font-semibold break-words">
                          {student.emergencyContact ||
                            settings?.contactPhone ||
                            'Not provided'}
                        </div>
                      </div>
                    </div>

                    <div className="flex gap-2 items-start">
                      <UserCheck className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                      <div className="min-w-0">
                        <div className="font-bold text-slate-500 uppercase text-[8px]">
                          Next of Kin
                        </div>
                        <div className="font-semibold break-words">
                          {student.nextOfKin || 'Not provided'}
                        </div>
                      </div>
                    </div>

                    <div className="flex gap-2 items-start">
                      <MapPin className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                      <div className="min-w-0">
                        <div className="font-bold text-slate-500 uppercase text-[8px]">
                          College Address
                        </div>
                        <div className="font-semibold leading-snug">
                          {settings?.address || 'Iguoriakhi, Edo State, Nigeria'}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="flex flex-col items-center justify-start pt-2 w-[76px]">
                  {settings?.studentIdCardSchoolStampUrl ? (
                    <img
                      src={settings.studentIdCardSchoolStampUrl}
                      alt="Official college stamp"
                      className="w-16 h-16 object-contain"
                    />
                  ) : (
                    <div className="w-16 h-16 rounded-full border-2 border-dashed border-emerald-700 flex flex-col items-center justify-center text-center text-[7px] font-black text-emerald-800 p-1">
                      <span>{shortName}</span>
                      <span className="border-t border-emerald-700 my-1 w-full" />
                      <span>OFFICIAL</span>
                    </div>
                  )}
                  <span className="mt-1 text-[7px] font-bold uppercase tracking-wider text-slate-500">
                    College Seal
                  </span>
                </div>
              </div>

              <div className="border-t border-emerald-200 pt-2 flex items-end justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-stretch gap-[2px] h-6 overflow-hidden">
                    {(matricNumber + matricNumber)
                      .split('')
                      .slice(0, 42)
                      .map((character, index) => (
                        <div
                          key={index}
                          className="bg-slate-900 shrink-0"
                          style={{
                            width: `${(character.charCodeAt(0) % 3) + 1}px`,
                          }}
                        />
                      ))}
                  </div>
                  <div className="font-mono text-[8px] text-slate-600 mt-1 break-all">
                    {matricNumber}
                  </div>
                  <div className="text-[7px] text-slate-500 mt-1">
                    If found, please return to the College Registrar.
                  </div>
                </div>

                <div className="text-right shrink-0">
                  {settings?.studentIdCardRectorSignatureUrl ? (
                    <img
                      src={settings.studentIdCardRectorSignatureUrl}
                      alt="Rector signature"
                      className="h-6 max-w-24 object-contain ml-auto"
                    />
                  ) : (
                    <div className="w-20 border-b border-slate-500 mb-1" />
                  )}
                  <div className="text-[8px] font-bold text-slate-800">
                    {rectorDisplayName?.trim() || 'Rector not assigned'}
                  </div>
                  <div className="text-[8px] uppercase font-bold text-slate-600">
                    {settings?.studentIdCardRectorTitle || 'Rector / Provost'}
                  </div>
                </div>
              </div>
            </div>

            <div className="bg-emerald-950 text-center text-[8px] tracking-widest uppercase text-emerald-100 py-1.5">
{(settings?.studentIdCardFooter || 'Knowledge - Innovation - Food Security')
                .replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key) => ({
                  fullName: String(student.fullName || ''),
                  matricNumber: String(student.matricNumber || ''),
                  programmeName: String(student.programmeName || ''),
                  departmentName: String(student.departmentName || ''),
                  session: String(settings?.currentSession || ''),
                  schoolName: String(settings?.institutionName || ''),
                })[key as 'fullName' | 'matricNumber' | 'programmeName' | 'departmentName' | 'session' | 'schoolName'] ?? '')}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};