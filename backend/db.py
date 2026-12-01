import copy
import json
import os
import random
import string
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Optional

import bcrypt

DB_FILE = Path(
    os.path.abspath(
        os.environ.get('EDOCASTI_DATA_FILE')
        or os.path.join(os.getcwd(), 'data', 'edocasti_db.json')
    )
)
DATA_DIR = DB_FILE.parent


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode('utf-8'), bcrypt.gensalt(rounds=10)).decode('utf-8')


def verify_password(password: str, password_hash: str) -> bool:
    try:
        return bcrypt.checkpw(password.encode('utf-8'), password_hash.encode('utf-8'))
    except Exception:
        return False


def compute_grade_and_points(total: float) -> Dict[str, Any]:
    if total >= 70:
        return {'grade': 'A', 'gradePoint': 5.0}
    if total >= 60:
        return {'grade': 'B', 'gradePoint': 4.0}
    if total >= 50:
        return {'grade': 'C', 'gradePoint': 3.0}
    if total >= 45:
        return {'grade': 'D', 'gradePoint': 2.0}
    if total >= 40:
        return {'grade': 'E', 'gradePoint': 1.0}
    return {'grade': 'F', 'gradePoint': 0.0}


class DatabaseEngine:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._use_postgres_state = os.environ.get('EDOCASTI_USE_POSTGRES_STATE') == 'true'
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        self._state: Dict[str, Any] = self._load_database()

    def initialize_persistent_store(self) -> None:
        if not self._use_postgres_state:
            return
        from backend.neon import get_pg_connection

        with get_pg_connection() as conn:
            if conn is None:
                return
            with self._lock:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        CREATE TABLE IF NOT EXISTS ecasti_application_state (
                            singleton_id SMALLINT PRIMARY KEY CHECK (singleton_id = 1),
                            state JSONB NOT NULL,
                            revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
                            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                        )
                        """
                    )
                    cur.execute("SELECT pg_advisory_xact_lock(hashtext('ecasti-json-state-v2'))")
                    cur.execute('SELECT state FROM ecasti_application_state WHERE singleton_id = 1')
                    row = cur.fetchone()
                    if row is not None:
                        self._state = row[0] if isinstance(row[0], dict) else json.loads(row[0])
                        print('[EDOCASTI Flask] loaded durable application state from PostgreSQL.')
                    else:
                        cur.execute(
                            'INSERT INTO ecasti_application_state (singleton_id, state) VALUES (1, %s::jsonb)',
                            (json.dumps(self._state),),
                        )
                        print('[EDOCASTI Flask] initialized PostgreSQL from current in-memory state.')
                conn.commit()

    def _load_database(self) -> Dict[str, Any]:
        if DB_FILE.exists():
            try:
                parsed = json.loads(DB_FILE.read_text(encoding='utf-8'))
                dirty = False
                fresh = self.generate_seed_data()

                if not parsed.get('departments'):
                    parsed['departments'] = fresh['departments']
                    dirty = True
                if not parsed.get('programmes'):
                    parsed['programmes'] = fresh['programmes']
                    dirty = True
                if not parsed.get('courses'):
                    parsed['courses'] = fresh['courses']
                    dirty = True
                if not parsed.get('users'):
                    parsed['users'] = fresh['users']
                    dirty = True
                else:
                    existing_emails = {str(u.get('email', '')).lower() for u in parsed['users']}
                    for u in fresh['users']:
                        if u['email'].lower() not in existing_emails:
                            parsed['users'].append(u)
                            dirty = True

                for key in (
                    'applications',
                    'students',
                    'registrations',
                    'results',
                    'feeSchedules',
                    'invoices',
                    'payments',
                    'attendance',
                    'supportTickets',
                    'auditLogs',
                    'newsArticles',
                    'progressionHistory',
                    'sliderSlides',
                    'issuedDocuments',
                    'feeCatalogItems',
                    'programFeeSchedules',
                    'programFeeScheduleItems',
                    'studentFeeObligations',
                    'studentPayments',
                    'studentPaymentAllocations',
                ):
                    if key not in parsed or parsed[key] is None:
                        parsed[key] = fresh.get(key, [])
                        dirty = True

                if 'settings' not in parsed or not isinstance(parsed['settings'], dict):
                    parsed['settings'] = fresh['settings']
                    dirty = True
                else:
                    parsed['settings'].setdefault('transcriptFee', 10000)
                    parsed['settings'].setdefault('certificateFee', 25000)

                if 'pageContent' not in parsed or not isinstance(parsed['pageContent'], dict):
                    parsed['pageContent'] = fresh['pageContent']
                    dirty = True

                if dirty:
                    self.save_state(parsed)
                return parsed
            except Exception as exc:
                print(f'[EDOCASTI Flask] Failed to read {DB_FILE} ({exc}); creating fresh seed.')

        seed = self.generate_seed_data()
        self.save_state(seed)
        return seed

    def get_state(self) -> Dict[str, Any]:
        return self._state

    def save_state(self, custom_state: Optional[Dict[str, Any]] = None) -> None:
        with self._lock:
            DATA_DIR.mkdir(parents=True, exist_ok=True)
            to_save = custom_state if custom_state is not None else self._state
            snapshot = json.dumps(to_save)
            tmp_file = Path(f'{DB_FILE}.tmp')
            tmp_file.write_text(snapshot, encoding='utf-8')
            os.replace(tmp_file, DB_FILE)

            if self._use_postgres_state:
                from backend.neon import get_pg_connection

                with get_pg_connection() as conn:
                    if conn is not None:
                        with conn.cursor() as cur:
                            cur.execute(
                                """
                                UPDATE ecasti_application_state
                                SET state = %s::jsonb, revision = revision + 1, updated_at = NOW()
                                WHERE singleton_id = 1
                                """,
                                (snapshot,),
                            )
                        conn.commit()

    def log_audit(
        self,
        action: str,
        resource: str,
        details: Dict[str, Any],
        user_id: Optional[str] = None,
        user_email: Optional[str] = None,
        ip_address: Optional[str] = None,
    ) -> Dict[str, Any]:
        suffix = ''.join(random.choices(string.ascii_lowercase + string.digits, k=5))
        entry = {
            'id': f'AUD-{int(time.time() * 1000)}-{suffix}',
            'timestamp': utc_now_iso(),
            'userId': user_id,
            'userEmail': user_email,
            'action': action,
            'resource': resource,
            'details': details,
            'ipAddress': ip_address,
        }
        with self._lock:
            logs = self._state.setdefault('auditLogs', [])
            logs.insert(0, entry)
            if len(logs) > 2000:
                self._state['auditLogs'] = logs[:2000]
            self.save_state()
        return entry

    def generate_seed_data(self) -> Dict[str, Any]:
        password_hash = hash_password('Password123!')

        settings = {
            'id': 'default',
            'institutionName': 'Edo State College of Agriculture, Science and Technology, Iguoriakhi',
            'shortName': 'EDOCASTI',
            'motto': 'Excellence in Agriculture, Science & Technology',
            'state': 'Edo State',
            'country': 'Nigeria',
            'currentSession': '2025/2026',
            'currentSemester': 'First Semester',
            'admissionsOpen': True,
            'courseRegistrationOpen': True,
            'feePaymentRequiredForReg': True,
            'contactEmail': 'info@edocasti.edu.ng',
            'contactPhone': '+234 803 000 1234',
            'address': 'Iguoriakhi Campus, Benin-Lagos Expressway, Edo State, Nigeria',
            'caMaxMarks': 40,
            'examMaxMarks': 60,
            'transcriptFee': 10000,
            'certificateFee': 25000,
        }

        departments = [
            {'id': 'dept-agric', 'code': 'AGT', 'name': 'Agricultural Technology & Agronomy'},
            {'id': 'dept-animal', 'code': 'AHP', 'name': 'Animal Health & Production Technology'},
            {'id': 'dept-fish', 'code': 'FIS', 'name': 'Fisheries & Aquaculture Technology'},
            {'id': 'dept-cs', 'code': 'COM', 'name': 'Computer Science & Software Systems'},
            {'id': 'dept-slt', 'code': 'SLT', 'name': 'Science Laboratory Technology (SLT)'},
            {'id': 'dept-food', 'code': 'FST', 'name': 'Food Science & Technology'},
            {'id': 'dept-eng', 'code': 'ABE', 'name': 'Agricultural & Bio-Environmental Engineering'},
            {'id': 'dept-mech', 'code': 'FMI', 'name': 'Farm Mechanization & Irrigation Technology'},
            {'id': 'dept-coop', 'code': 'CEM', 'name': 'Cooperative Economics & Management'},
            {'id': 'dept-agribus', 'code': 'ABM', 'name': 'Agribusiness Management'},
        ]

        programmes = [
            {
                'id': 'prog-nd-agric',
                'departmentId': 'dept-agric',
                'code': 'ND-AGT',
                'name': 'National Diploma in Agricultural Technology',
                'qualification': 'ND',
                'semester': 'First Semester',
                'durationYears': 2,
                'description': 'Comprehensive practical training in modern mechanized farming, soil science, and crop production.',
                'requirements': ['5 O-level credits including English, Mathematics, Chemistry, Agricultural Science or Biology'],
            },
            {
                'id': 'prog-hnd-agric',
                'departmentId': 'dept-agric',
                'code': 'HND-AGT',
                'name': 'Higher National Diploma in Agricultural Technology',
                'qualification': 'HND',
                'semester': 'First Semester',
                'durationYears': 2,
                'description': 'Advanced agronomy, agribusiness project execution, farm mechanization management.',
                'requirements': ['National Diploma in Agricultural Technology with minimum Lower Credit and 1 year SIWES'],
            },
            {
                'id': 'prog-nd-cs',
                'departmentId': 'dept-cs',
                'code': 'ND-COM',
                'name': 'National Diploma in Computer Science',
                'qualification': 'ND',
                'semester': 'First Semester',
                'durationYears': 2,
                'description': 'Programming, web systems, database design, computer hardware, and agro-informatics.',
                'requirements': ['5 O-level credits including English, Mathematics, Physics, and two other science subjects'],
            },
            {
                'id': 'prog-hnd-cs',
                'departmentId': 'dept-cs',
                'code': 'HND-COM',
                'name': 'Higher National Diploma in Computer Science',
                'qualification': 'HND',
                'semester': 'First Semester',
                'durationYears': 2,
                'description': 'Software engineering, systems architecture, cloud computing, and AI data systems.',
                'requirements': ['ND in Computer Science with minimum Lower Credit and 1 year industrial experience'],
            },
            {
                'id': 'prog-nd-slt',
                'departmentId': 'dept-slt',
                'code': 'ND-SLT',
                'name': 'National Diploma in Science Laboratory Technology',
                'qualification': 'ND',
                'semester': 'First Semester',
                'durationYears': 2,
                'description': 'Applied biochemistry, analytical chemistry, microbiological techniques, instrumentation.',
                'requirements': ['5 O-level credits including English, Mathematics, Biology, Chemistry, and Physics'],
            },
            {
                'id': 'prog-nd-fst',
                'departmentId': 'dept-food',
                'code': 'ND-FST',
                'name': 'National Diploma in Food Science and Technology',
                'qualification': 'ND',
                'semester': 'First Semester',
                'durationYears': 2,
                'description': 'Food processing, quality assurance, preservation biotechnology, and post-harvest engineering.',
                'requirements': ['5 O-level credits including English, Mathematics, Chemistry, Biology or Agricultural Science'],
            },
            {
                'id': 'prog-nd-animal',
                'departmentId': 'dept-animal',
                'code': 'ND-AHP',
                'name': 'National Diploma in Animal Health and Production',
                'qualification': 'ND',
                'semester': 'First Semester',
                'durationYears': 2,
                'description': 'Livestock management, veterinary hygiene, ruminant and poultry nutrition, breeding.',
                'requirements': ['5 O-level credits including English, Mathematics, Biology or Agricultural Science, Chemistry'],
            },
            {
                'id': 'prog-nd-fish',
                'departmentId': 'dept-fish',
                'code': 'ND-FIS',
                'name': 'National Diploma in Fisheries Technology',
                'qualification': 'ND',
                'semester': 'First Semester',
                'durationYears': 2,
                'description': 'Hatchery operations, fish feed formulation, pond management, and aquatic biology.',
                'requirements': ['5 O-level credits including English, Mathematics, Biology or Agricultural Science, Chemistry'],
            },
            {
                'id': 'prog-nd-eng',
                'departmentId': 'dept-eng',
                'code': 'ND-ABE',
                'name': 'National Diploma in Agricultural & Bio-Environmental Engineering',
                'qualification': 'ND',
                'semester': 'First Semester',
                'durationYears': 2,
                'description': 'Irrigation architecture, tractor maintenance, bio-energy systems, and soil conservation infrastructure.',
                'requirements': ['5 O-level credits including English, Mathematics, Physics, Chemistry, and Biology/Agric'],
            },
            {
                'id': 'prog-nd-mech',
                'departmentId': 'dept-mech',
                'code': 'ND-FMI',
                'name': 'National Diploma in Farm Mechanization & Irrigation Technology',
                'qualification': 'ND',
                'semester': 'First Semester',
                'durationYears': 2,
                'description': 'Precision tillage machinery, drip irrigation systems, and mechanized post-harvest equipment.',
                'requirements': ['5 O-level credits including English, Mathematics, Physics, and Technical Drawing/Agric'],
            },
            {
                'id': 'prog-nd-coop',
                'departmentId': 'dept-coop',
                'code': 'ND-CEM',
                'name': 'National Diploma in Cooperative Economics & Management',
                'qualification': 'ND',
                'semester': 'First Semester',
                'durationYears': 2,
                'description': 'Agricultural value chain finance, rural cooperatives, microcredit, and enterprise governance.',
                'requirements': ['5 O-level credits including English, Mathematics, Economics, and two relevant subjects'],
            },
            {
                'id': 'prog-nd-agribus',
                'departmentId': 'dept-agribus',
                'code': 'ND-ABM',
                'name': 'National Diploma in Agribusiness Management',
                'qualification': 'ND',
                'semester': 'First Semester',
                'durationYears': 2,
                'description': 'Agricultural market linkage, agro-commodity trading, supply chain logistics, and entrepreneurship.',
                'requirements': ['5 O-level credits including English, Mathematics, Economics/Commerce, and Agric Science'],
            },
        ]

        users = [
            {
                'id': 'usr-superadmin',
                'email': 'superadmin@edocasti.edu.ng',
                'passwordHash': password_hash,
                'fullName': 'Engr. Osasere Igbinedion',
                'role': 'SUPER_ADMIN',
                'phone': '+234 802 111 2233',
                'isActive': True,
                'isLocked': False,
                'failedLoginAttempts': 0,
                'createdAt': '2025-01-10T08:00:00Z',
            },
            {
                'id': 'usr-admin',
                'email': 'admin@edocasti.edu.ng',
                'passwordHash': password_hash,
                'fullName': 'Dr. (Mrs) Ekiomado Omoruyi',
                'role': 'INSTITUTION_ADMIN',
                'phone': '+234 803 222 3344',
                'isActive': True,
                'isLocked': False,
                'failedLoginAttempts': 0,
                'createdAt': '2025-01-11T08:00:00Z',
            },
            {
                'id': 'usr-rector',
                'email': 'rector@edocasti.edu.ng',
                'passwordHash': password_hash,
                'fullName': 'Prof. Patrick O. Aghimien',
                'role': 'RECTOR',
                'phone': '+234 805 333 4455',
                'isActive': True,
                'isLocked': False,
                'failedLoginAttempts': 0,
                'createdAt': '2025-01-10T09:00:00Z',
            },
            {
                'id': 'usr-registrar',
                'email': 'registrar@edocasti.edu.ng',
                'passwordHash': password_hash,
                'fullName': 'Barr. Itohan Edokpayi',
                'role': 'REGISTRAR',
                'phone': '+234 806 444 5566',
                'isActive': True,
                'isLocked': False,
                'failedLoginAttempts': 0,
                'createdAt': '2025-01-12T08:30:00Z',
            },
            {
                'id': 'usr-admissions',
                'email': 'admissions@edocasti.edu.ng',
                'passwordHash': password_hash,
                'fullName': 'Mr. Jude Osahon',
                'role': 'ADMISSIONS_OFFICER',
                'phone': '+234 807 555 6677',
                'isActive': True,
                'isLocked': False,
                'failedLoginAttempts': 0,
                'createdAt': '2025-01-12T09:00:00Z',
            },
            {
                'id': 'usr-hod-agric',
                'email': 'hod.agric@edocasti.edu.ng',
                'passwordHash': password_hash,
                'fullName': 'Dr. Monday Osa-Egharevba',
                'role': 'HOD',
                'departmentId': 'dept-agric',
                'phone': '+234 808 666 7788',
                'isActive': True,
                'isLocked': False,
                'failedLoginAttempts': 0,
                'createdAt': '2025-01-12T10:00:00Z',
            },
            {
                'id': 'usr-examofficer',
                'email': 'examofficer@edocasti.edu.ng',
                'passwordHash': password_hash,
                'fullName': 'Dr. (Mrs) Osarugue Iyoha',
                'role': 'EXAM_OFFICER',
                'phone': '+234 808 222 5533',
                'isActive': True,
                'isLocked': False,
                'failedLoginAttempts': 0,
                'createdAt': '2025-01-12T10:30:00Z',
            },
            {
                'id': 'usr-lecturer-agric',
                'email': 'lecturer.agric@edocasti.edu.ng',
                'passwordHash': password_hash,
                'fullName': 'Dr. Osaze Obanor',
                'role': 'LECTURER',
                'departmentId': 'dept-agric',
                'phone': '+234 809 777 8899',
                'isActive': True,
                'isLocked': False,
                'failedLoginAttempts': 0,
                'createdAt': '2025-01-14T08:00:00Z',
            },
            {
                'id': 'usr-lecturer-cs',
                'email': 'lecturer.cs@edocasti.edu.ng',
                'passwordHash': password_hash,
                'fullName': 'Engr. Joy Akhere',
                'role': 'LECTURER',
                'departmentId': 'dept-cs',
                'phone': '+234 802 888 9900',
                'isActive': True,
                'isLocked': False,
                'failedLoginAttempts': 0,
                'createdAt': '2025-01-14T08:30:00Z',
            },
            {
                'id': 'usr-bursar',
                'email': 'bursar@edocasti.edu.ng',
                'passwordHash': password_hash,
                'fullName': 'Mr. Festus Ojo (FCA)',
                'role': 'BURSAR',
                'phone': '+234 803 999 0011',
                'isActive': True,
                'isLocked': False,
                'failedLoginAttempts': 0,
                'createdAt': '2025-01-12T11:00:00Z',
            },
            {
                'id': 'usr-student-1',
                'email': 'student.agric@edocasti.edu.ng',
                'passwordHash': password_hash,
                'fullName': 'Blessing Osasogie Omorodion',
                'role': 'STUDENT',
                'phone': '+234 810 111 2233',
                'isActive': True,
                'isLocked': False,
                'failedLoginAttempts': 0,
                'createdAt': '2025-02-01T10:00:00Z',
            },
            {
                'id': 'usr-student-2',
                'email': 'student.cs@edocasti.edu.ng',
                'passwordHash': password_hash,
                'fullName': 'Emanuel Kelvin Igbinoba',
                'role': 'STUDENT',
                'phone': '+234 812 222 3344',
                'isActive': True,
                'isLocked': False,
                'failedLoginAttempts': 0,
                'createdAt': '2025-02-01T10:30:00Z',
            },
            {
                'id': 'usr-applicant-1',
                'email': 'applicant.jerry@gmail.com',
                'passwordHash': password_hash,
                'fullName': 'Jerry Osamudiamen Idahosa',
                'role': 'APPLICANT',
                'phone': '+234 814 333 4455',
                'isActive': True,
                'isLocked': False,
                'failedLoginAttempts': 0,
                'createdAt': '2025-03-01T12:00:00Z',
            },
        ]

        courses = [
            {
                'id': 'crs-agt111',
                'departmentId': 'dept-agric',
                'programmeId': 'prog-nd-agric',
                'code': 'AGT 111',
                'title': 'Introduction to Agricultural Science & Agronomy',
                'creditUnits': 3,
                'level': 'ND I',
                'semester': 'First Semester',
                'lecturerId': 'usr-lecturer-agric',
                'lecturerName': 'Dr. Osaze Obanor',
                'isCompulsory': True,
            },
            {
                'id': 'crs-agt112',
                'departmentId': 'dept-agric',
                'programmeId': 'prog-nd-agric',
                'code': 'AGT 112',
                'title': 'Principles of Crop Production & Soil Fertility',
                'creditUnits': 3,
                'level': 'ND I',
                'semester': 'First Semester',
                'lecturerId': 'usr-lecturer-agric',
                'lecturerName': 'Dr. Osaze Obanor',
                'isCompulsory': True,
            },
            {
                'id': 'crs-agt113',
                'departmentId': 'dept-agric',
                'programmeId': 'prog-nd-agric',
                'code': 'AGT 113',
                'title': 'Farm Workshop Practice & Safety',
                'creditUnits': 2,
                'level': 'ND I',
                'semester': 'First Semester',
                'lecturerId': 'usr-hod-agric',
                'lecturerName': 'Dr. Monday Osa-Egharevba',
                'isCompulsory': True,
            },
            {
                'id': 'crs-gns101',
                'departmentId': 'dept-agric',
                'programmeId': 'prog-nd-agric',
                'code': 'GNS 101',
                'title': 'Use of English & Communication Skills I',
                'creditUnits': 2,
                'level': 'ND I',
                'semester': 'First Semester',
                'lecturerName': 'General Studies Unit',
                'isCompulsory': True,
            },
            {
                'id': 'crs-agt121',
                'departmentId': 'dept-agric',
                'programmeId': 'prog-nd-agric',
                'code': 'AGT 121',
                'title': 'Soil Conservation & Irrigation Fundamentals',
                'creditUnits': 3,
                'level': 'ND I',
                'semester': 'Second Semester',
                'lecturerId': 'usr-lecturer-agric',
                'lecturerName': 'Dr. Osaze Obanor',
                'isCompulsory': True,
            },
            {
                'id': 'crs-agt122',
                'departmentId': 'dept-agric',
                'programmeId': 'prog-nd-agric',
                'code': 'AGT 122',
                'title': 'Agricultural Economics & Farm Extension',
                'creditUnits': 2,
                'level': 'ND I',
                'semester': 'Second Semester',
                'lecturerId': 'usr-lecturer-agric',
                'lecturerName': 'Dr. Osaze Obanor',
                'isCompulsory': True,
            },
            {
                'id': 'crs-agt211',
                'departmentId': 'dept-agric',
                'programmeId': 'prog-nd-agric',
                'code': 'AGT 211',
                'title': 'Mechanized Crop Production & Weed Management',
                'creditUnits': 3,
                'level': 'ND II',
                'semester': 'First Semester',
                'lecturerId': 'usr-lecturer-agric',
                'lecturerName': 'Dr. Osaze Obanor',
                'isCompulsory': True,
            },
            {
                'id': 'crs-agt221',
                'departmentId': 'dept-agric',
                'programmeId': 'prog-nd-agric',
                'code': 'AGT 221',
                'title': 'Post-Harvest Technology & Agricultural Project',
                'creditUnits': 4,
                'level': 'ND II',
                'semester': 'Second Semester',
                'lecturerId': 'usr-hod-agric',
                'lecturerName': 'Dr. Monday Osa-Egharevba',
                'isCompulsory': True,
            },
            {
                'id': 'crs-com111',
                'departmentId': 'dept-cs',
                'programmeId': 'prog-nd-cs',
                'code': 'COM 111',
                'title': 'Introduction to Computing & Logic',
                'creditUnits': 3,
                'level': 'ND I',
                'semester': 'First Semester',
                'lecturerId': 'usr-lecturer-cs',
                'lecturerName': 'Engr. Joy Akhere',
                'isCompulsory': True,
            },
            {
                'id': 'crs-com112',
                'departmentId': 'dept-cs',
                'programmeId': 'prog-nd-cs',
                'code': 'COM 112',
                'title': 'Computer Programming Using Python',
                'creditUnits': 3,
                'level': 'ND I',
                'semester': 'First Semester',
                'lecturerId': 'usr-lecturer-cs',
                'lecturerName': 'Engr. Joy Akhere',
                'isCompulsory': True,
            },
            {
                'id': 'crs-com121',
                'departmentId': 'dept-cs',
                'programmeId': 'prog-nd-cs',
                'code': 'COM 121',
                'title': 'Database Design & Relational Systems',
                'creditUnits': 3,
                'level': 'ND I',
                'semester': 'Second Semester',
                'lecturerId': 'usr-lecturer-cs',
                'lecturerName': 'Engr. Joy Akhere',
                'isCompulsory': True,
            },
            {
                'id': 'crs-com211',
                'departmentId': 'dept-cs',
                'programmeId': 'prog-nd-cs',
                'code': 'COM 211',
                'title': 'Software Engineering & Systems Analysis',
                'creditUnits': 3,
                'level': 'ND II',
                'semester': 'First Semester',
                'lecturerId': 'usr-lecturer-cs',
                'lecturerName': 'Engr. Joy Akhere',
                'isCompulsory': True,
            },
            {
                'id': 'crs-com221',
                'departmentId': 'dept-cs',
                'programmeId': 'prog-nd-cs',
                'code': 'COM 221',
                'title': 'Applied Agro-Informatics Project',
                'creditUnits': 4,
                'level': 'ND II',
                'semester': 'Second Semester',
                'lecturerId': 'usr-lecturer-cs',
                'lecturerName': 'Engr. Joy Akhere',
                'isCompulsory': True,
            },
            {
                'id': 'crs-slt111',
                'departmentId': 'dept-slt',
                'programmeId': 'prog-nd-slt',
                'code': 'SLT 111',
                'title': 'Laboratory Techniques & Chemical Safety',
                'creditUnits': 3,
                'level': 'ND I',
                'semester': 'First Semester',
                'lecturerName': 'SLT Faculty',
                'isCompulsory': True,
            },
            {
                'id': 'crs-ahp111',
                'departmentId': 'dept-animal',
                'programmeId': 'prog-nd-animal',
                'code': 'AHP 111',
                'title': 'Anatomy and Physiology of Farm Animals',
                'creditUnits': 3,
                'level': 'ND I',
                'semester': 'First Semester',
                'lecturerName': 'Animal Health Faculty',
                'isCompulsory': True,
            },
        ]

        students = [
            {
                'id': 'std-1',
                'matricNumber': 'EDOCASTI/ND/2024/0101',
                'userId': 'usr-student-1',
                'programmeId': 'prog-nd-agric',
                'departmentId': 'dept-agric',
                'level': 'ND I',
                'sessionAdmitted': '2024/2025',
                'academicStatus': 'Good Standing',
                'progressionStage': 'ND_I',
                'progressionStatus': 'ACTIVE',
                'extensionYear': 0,
                'gender': 'Female',
                'dob': '2004-05-18',
                'emergencyContact': 'Mr. Peter Omorodion (+234 803 444 8899)',
                'nextOfKin': 'Mrs. Victoria Omorodion (Mother)',
                'cgpa': 3.75,
                'totalCreditsEarned': 22,
                'acceptanceFeePaid': False,
                'acceptanceFeeAmount': 15000,
            },
            {
                'id': 'std-2',
                'matricNumber': 'EDOCASTI/ND/2024/0202',
                'userId': 'usr-student-2',
                'programmeId': 'prog-nd-cs',
                'departmentId': 'dept-cs',
                'level': 'ND I',
                'sessionAdmitted': '2024/2025',
                'academicStatus': 'Good Standing',
                'progressionStage': 'ND_I',
                'progressionStatus': 'ACTIVE',
                'extensionYear': 0,
                'gender': 'Male',
                'dob': '2003-11-24',
                'emergencyContact': 'Chief G. O. Igbinoba (+234 802 555 7711)',
                'nextOfKin': 'Chief G. O. Igbinoba (Father)',
                'cgpa': 4.15,
                'totalCreditsEarned': 24,
                'acceptanceFeePaid': False,
                'acceptanceFeeAmount': 15000,
            },
        ]

        applications = [
            {
                'id': 'app-001',
                'applicationNumber': 'EDOCASTI/2025/APP-00109',
                'userId': 'usr-applicant-1',
                'programmeId': 'prog-nd-agric',
                'session': '2025/2026',
                'firstName': 'Jerry',
                'lastName': 'Idahosa',
                'otherNames': 'Osamudiamen',
                'gender': 'Male',
                'dob': '2005-08-14',
                'phone': '+234 814 333 4455',
                'email': 'applicant.jerry@gmail.com',
                'stateOfOrigin': 'Edo State',
                'lga': 'Oredo',
                'residentialAddress': '14 Stadium Road, Benin City, Edo State',
                'oLevelResults': [
                    {'subject': 'English Language', 'grade': 'C4', 'examNumber': '420199201', 'examType': 'WAEC'},
                    {'subject': 'Mathematics', 'grade': 'B3', 'examNumber': '420199201', 'examType': 'WAEC'},
                    {'subject': 'Agricultural Science', 'grade': 'A1', 'examNumber': '420199201', 'examType': 'WAEC'},
                    {'subject': 'Biology', 'grade': 'B2', 'examNumber': '420199201', 'examType': 'WAEC'},
                    {'subject': 'Chemistry', 'grade': 'C5', 'examNumber': '420199201', 'examType': 'WAEC'},
                ],
                'status': 'OFFERED',
                'screeningNotes': 'Candidate meets all departmental O-Level requirements with strong performance in Agric Science and Biology.',
                'reviewedBy': 'Mr. Jude Osahon (Admissions Officer)',
                'submittedAt': '2025-03-05T14:22:00Z',
                'decisionAt': '2025-03-12T10:00:00Z',
            },
            {
                'id': 'app-002',
                'applicationNumber': 'EDOCASTI/2025/APP-00110',
                'userId': 'usr-superadmin',
                'programmeId': 'prog-nd-cs',
                'session': '2025/2026',
                'firstName': 'Courage',
                'lastName': 'Enabulele',
                'otherNames': 'Nosa',
                'gender': 'Female',
                'dob': '2005-03-20',
                'phone': '+234 809 111 9922',
                'email': 'courage.enabs@gmail.com',
                'stateOfOrigin': 'Edo State',
                'lga': 'Ikpoba-Okha',
                'residentialAddress': '8 Upper Sakponba Road, Benin City',
                'oLevelResults': [
                    {'subject': 'English Language', 'grade': 'B3', 'examNumber': '51928371', 'examType': 'NECO'},
                    {'subject': 'Mathematics', 'grade': 'A1', 'examNumber': '51928371', 'examType': 'NECO'},
                    {'subject': 'Physics', 'grade': 'B2', 'examNumber': '51928371', 'examType': 'NECO'},
                    {'subject': 'Chemistry', 'grade': 'B3', 'examNumber': '51928371', 'examType': 'NECO'},
                    {'subject': 'Computer Studies', 'grade': 'A1', 'examNumber': '51928371', 'examType': 'NECO'},
                ],
                'status': 'SUBMITTED',
                'screeningNotes': 'Pending credential verification by Admissions committee.',
                'submittedAt': '2025-03-08T09:15:00Z',
            },
        ]

        fee_schedules = [
            {'id': 'fee-nd1-tuit', 'programmeId': 'prog-nd-agric', 'level': 'ND I', 'session': '2025/2026', 'title': 'ND Agricultural Technology Tuition Fee', 'category': 'Tuition', 'amount': 45000},
            {'id': 'fee-nd1-cs-tuit', 'programmeId': 'prog-nd-cs', 'level': 'ND I', 'session': '2025/2026', 'title': 'ND Computer Science Tuition Fee', 'category': 'Tuition', 'amount': 48000},
            {'id': 'fee-nd1-acc', 'level': 'ND I', 'session': '2025/2026', 'title': 'Admission Acceptance Fee', 'category': 'Acceptance', 'amount': 15000},
            {'id': 'fee-nd1-lab', 'level': 'ND I', 'session': '2025/2026', 'title': 'Practical Farm & Laboratory Levy', 'category': 'Laboratory', 'amount': 12500},
            {'id': 'fee-nd1-ict', 'level': 'ND I', 'session': '2025/2026', 'title': 'ICT & Portal Service Fee', 'category': 'Registration', 'amount': 7500},
        ]

        invoices = [
            {
                'id': 'inv-001',
                'invoiceNumber': 'INV/2025/08191',
                'studentId': 'std-1',
                'session': '2025/2026',
                'title': 'ND I 2025/2026 Consolidated College Fees',
                'amount': 65000,
                'amountPaid': 65000,
                'status': 'PAID',
                'dueDate': '2025-11-30',
                'createdAt': '2025-10-01T08:00:00Z',
            },
            {
                'id': 'inv-002',
                'invoiceNumber': 'INV/2025/08192',
                'studentId': 'std-2',
                'session': '2025/2026',
                'title': 'ND I 2025/2026 Consolidated College Fees',
                'amount': 65000,
                'amountPaid': 35000,
                'status': 'PARTIAL',
                'dueDate': '2025-11-30',
                'createdAt': '2025-10-01T08:00:00Z',
            },
        ]

        payments = [
            {
                'id': 'pay-001',
                'reference': 'EDOCASTI-TX-882190',
                'invoiceId': 'inv-001',
                'studentId': 'std-1',
                'amount': 65000,
                'channel': 'Remita',
                'status': 'VERIFIED',
                'providerReference': 'RRR-3991-8821-002',
                'paidAt': '2025-10-05T11:45:00Z',
                'verifiedBy': 'Mr. Festus Ojo (Bursar)',
            },
            {
                'id': 'pay-002',
                'reference': 'EDOCASTI-TX-882191',
                'invoiceId': 'inv-002',
                'studentId': 'std-2',
                'amount': 35000,
                'channel': 'Interswitch',
                'status': 'VERIFIED',
                'providerReference': 'ISW-9921-7712',
                'paidAt': '2025-10-10T14:30:00Z',
                'verifiedBy': 'Mr. Festus Ojo (Bursar)',
            },
        ]

        registrations = [
            {
                'id': 'reg-001',
                'studentId': 'std-1',
                'session': '2025/2026',
                'semester': 'First Semester',
                'level': 'ND I',
                'courseIds': ['crs-agt111', 'crs-agt112', 'crs-agt113', 'crs-gns101'],
                'totalCredits': 10,
                'status': 'APPROVED_BY_HOD',
                'approvedAt': '2025-10-15T10:00:00Z',
                'approvedBy': 'Dr. Monday Osa-Egharevba (HOD)',
                'createdAt': '2025-10-12T09:00:00Z',
            },
        ]

        results = [
            {
                'id': 'res-001',
                'courseId': 'crs-agt111',
                'studentId': 'std-1',
                'matricNumber': 'EDOCASTI/ND/2024/0101',
                'studentName': 'Blessing Osasogie Omorodion',
                'session': '2025/2026',
                'semester': 'First Semester',
                'caScore': 34,
                'examScore': 48,
                'totalScore': 82,
                'grade': 'A',
                'gradePoint': 5.0,
                'status': 'PUBLISHED',
                'submittedBy': 'Dr. Osaze Obanor',
                'verifiedBy': 'Dr. Monday Osa-Egharevba',
                'approvedBy': 'Senate / Academic Board',
                'publishedAt': '2026-02-10T12:00:00Z',
            },
            {
                'id': 'res-002',
                'courseId': 'crs-agt112',
                'studentId': 'std-1',
                'matricNumber': 'EDOCASTI/ND/2024/0101',
                'studentName': 'Blessing Osasogie Omorodion',
                'session': '2025/2026',
                'semester': 'First Semester',
                'caScore': 28,
                'examScore': 41,
                'totalScore': 69,
                'grade': 'B',
                'gradePoint': 4.0,
                'status': 'PUBLISHED',
                'submittedBy': 'Dr. Osaze Obanor',
                'verifiedBy': 'Dr. Monday Osa-Egharevba',
                'approvedBy': 'Senate / Academic Board',
                'publishedAt': '2026-02-10T12:00:00Z',
            },
            {
                'id': 'res-003',
                'courseId': 'crs-com111',
                'studentId': 'std-2',
                'matricNumber': 'EDOCASTI/ND/2024/0202',
                'studentName': 'Emanuel Kelvin Igbinoba',
                'session': '2025/2026',
                'semester': 'First Semester',
                'caScore': 36,
                'examScore': 50,
                'totalScore': 86,
                'grade': 'A',
                'gradePoint': 5.0,
                'status': 'PUBLISHED',
                'submittedBy': 'Engr. Joy Akhere',
                'verifiedBy': 'Head of Department',
                'approvedBy': 'Senate / Academic Board',
                'publishedAt': '2026-02-10T12:00:00Z',
            },
        ]

        attendance = [
            {
                'id': 'att-001',
                'courseId': 'crs-agt111',
                'lecturerId': 'usr-lecturer-agric',
                'date': '2025-10-18',
                'type': 'Field Practical',
                'topic': 'Soil Profiling and Soil Horizon Identification at College Research Farm',
                'records': [
                    {'studentId': 'std-1', 'matricNumber': 'EDOCASTI/ND/2024/0101', 'studentName': 'Blessing Osasogie Omorodion', 'isPresent': True},
                ],
            },
            {
                'id': 'att-002',
                'courseId': 'crs-com112',
                'lecturerId': 'usr-lecturer-cs',
                'date': '2025-10-20',
                'type': 'Laboratory',
                'topic': 'Data Types, Control Structures, and Functional Programming in Python',
                'records': [
                    {'studentId': 'std-2', 'matricNumber': 'EDOCASTI/ND/2024/0202', 'studentName': 'Emanuel Kelvin Igbinoba', 'isPresent': True},
                ],
            },
        ]

        support_tickets = [
            {
                'id': 'tkt-001',
                'ticketNumber': 'TKT-2025-0041',
                'userId': 'usr-student-1',
                'userName': 'Blessing Osasogie Omorodion',
                'userEmail': 'student.agric@edocasti.edu.ng',
                'subject': 'Course Registration Slip print request after addition of elective',
                'category': 'Course Registration',
                'priority': 'MEDIUM',
                'status': 'RESOLVED',
                'messages': [
                    {
                        'sender': 'Blessing Osasogie Omorodion',
                        'role': 'STUDENT',
                        'message': 'Good day Registry, my HOD approved my course registration but I need to ensure GNS 101 reflects correctly on my printed slip.',
                        'timestamp': '2025-10-16T11:00:00Z',
                    },
                    {
                        'sender': 'Registry Helpdesk',
                        'role': 'REGISTRAR',
                        'message': 'Hello Blessing, your course registration record has been updated and synchronized. You can now download the official slip directly from your portal dashboard.',
                        'timestamp': '2025-10-16T14:30:00Z',
                    },
                ],
                'createdAt': '2025-10-16T11:00:00Z',
            },
        ]

        audit_logs = [
            {
                'id': 'AUD-001',
                'timestamp': '2025-01-10T08:00:00Z',
                'userId': 'usr-superadmin',
                'userEmail': 'superadmin@edocasti.edu.ng',
                'action': 'SYSTEM_INITIALIZATION',
                'resource': 'INSTITUTION_PROFILE',
                'details': {'message': 'Initialized EDOCASTI Portal system database and security core.'},
            },
            {
                'id': 'AUD-002',
                'timestamp': '2025-03-12T10:00:00Z',
                'userId': 'usr-admissions',
                'userEmail': 'admissions@edocasti.edu.ng',
                'action': 'ADMISSION_OFFER_ISSUED',
                'resource': 'APPLICATION_001',
                'details': {'applicantName': 'Jerry Idahosa', 'programme': 'ND-AGT', 'decision': 'OFFERED'},
            },
            {
                'id': 'AUD-003',
                'timestamp': '2025-10-05T11:45:00Z',
                'userId': 'usr-bursar',
                'userEmail': 'bursar@edocasti.edu.ng',
                'action': 'PAYMENT_VERIFIED',
                'resource': 'INV/2025/08191',
                'details': {'amount': 65000, 'reference': 'EDOCASTI-TX-882190', 'channel': 'Remita'},
            },
        ]

        news_articles = [
            {
                'id': 'news-001',
                'title': 'Edo State Government Commissions Modernized Greenhouse & Tractor Mechanization Hub at Iguoriakhi',
                'slug': 'edo-govt-commissions-modern-greenhouse-hub',
                'summary': 'His Excellency commissions expanded 1,500-acre smart irrigation demonstration perimeter, automated climate greenhouses, and heavy farm equipment workshops.',
                'content': 'In fulfillment of the agricultural transformation blueprint for Edo State, the executive governor has officially commissioned the expanded Iguoriakhi Campus mechanization complex. The modern infrastructure provides students of Agricultural Technology, Bio-Environmental Engineering, and Agronomy with hands-on exposure to mechanized seeders, automated harvesters, and solar-powered drip irrigation grids.',
                'category': 'Research & Farm',
                'isFeaturedInSlider': True,
                'status': 'PUBLISHED',
                'author': 'Information & Protocol Directorate',
                'publishedAt': '2025-10-10T09:00:00Z',
                'views': 1240,
            },
            {
                'id': 'news-002',
                'title': 'Academic Board Announces 2025/2026 Online Screening & Admission Criteria',
                'slug': 'academic-board-releases-admissions-guidelines',
                'summary': 'Prospective National Diploma (ND) and Higher National Diploma (HND) candidates can now apply and track real-time O-Level vetting online.',
                'content': 'The College Admissions Committee wishes to inform the general public and prospective applicants that online registration for the 2025/2026 academic session has formally commenced. All candidates with minimum requirements in WAEC/NECO/NABTEB are invited to upload their biodata and examination credentials directly through the integrated portal.',
                'category': 'Admissions',
                'isFeaturedInSlider': True,
                'status': 'PUBLISHED',
                'author': 'Office of the College Registrar',
                'publishedAt': '2025-10-08T11:30:00Z',
                'views': 3820,
            },
            {
                'id': 'news-003',
                'title': 'EDOCASTI Computer Science & Agro-Informatics Faculty Deploys AI Crop Disease Diagnostics Model',
                'slug': 'cs-department-deploys-ai-crop-diagnostics',
                'summary': 'Innovative collaboration between Department of Computer Science and Department of Agricultural Technology yields real-time cassava and maize blight detection tool.',
                'content': 'Staff and student researchers from the Department of Computer Science & Software Systems, in active collaboration with the Department of Agricultural Technology, have launched a pilot mobile-ready machine learning model capable of detecting early fungal blight and pest infestation from smartphone farm photos.',
                'category': 'Research & Farm',
                'isFeaturedInSlider': False,
                'status': 'PUBLISHED',
                'author': 'ICT & Applied Innovation Centre',
                'publishedAt': '2025-09-28T14:15:00Z',
                'views': 890,
            },
            {
                'id': 'news-004',
                'title': 'Bursary Notice: Seamless Remita Electronic Payment Reconciliation for Consolidated Fees',
                'slug': 'bursary-electronic-fee-reconciliation-guidelines',
                'summary': 'Students are advised to generate authenticated invoices via the portal and verify payments instantly without physical bank queuing.',
                'content': 'The Bursary Directorate has streamlined all student fees collections. Payment references (RRR) are dynamically generated per enrolled semester, allowing instant verification and automated production of printable electronic bursary receipts recognized for examination hall clearance.',
                'category': 'Notice',
                'isFeaturedInSlider': False,
                'status': 'PUBLISHED',
                'author': 'Directorate of Bursary & Accounts',
                'publishedAt': '2025-09-20T08:00:00Z',
                'views': 1750,
            },
        ]

        slider_slides = [
            {
                'id': 'slide-01',
                'title': 'Excellence in Agricultural Mechanization & Food Security',
                'subtitle': 'Empowering Nigeria’s next generation of agronomists, bio-environmental engineers, and agro-technologists with world-class practical skills at Iguoriakhi Main Campus.',
                'badge': '2025/2026 Admissions Open',
                'bgGradient': 'from-emerald-950 via-emerald-900 to-slate-950',
                'accentColor': 'amber-400',
                'ctaText': 'Apply for Admission Online',
                'ctaTab': 'admissions',
                'ctaSubSection': 'form',
                'iconName': 'Sparkles',
                'order': 1,
                'isActive': True,
            },
            {
                'id': 'slide-02',
                'title': '1,500-Acre Demonstration Farms & Modernized Greenhouses',
                'subtitle': 'From automated drip-line irrigation to high-yield cassava multiplication and commercial poultry breeding, experience cutting-edge hands-on technical education.',
                'badge': 'Research & Field Practicum',
                'bgGradient': 'from-green-950 via-emerald-900 to-amber-950',
                'accentColor': 'amber-300',
                'ctaText': 'Explore Academic Programmes',
                'ctaTab': 'public',
                'ctaSubSection': 'programmes',
                'iconName': 'Tractor',
                'order': 2,
                'isActive': True,
            },
            {
                'id': 'slide-03',
                'title': 'Fully Integrated Student Lifecycle & Digital Services',
                'subtitle': 'Register semester course units, download HOD-cleared slips, check Senate-approved grades, settle fees via Remita, and access official transcripts 24/7.',
                'badge': '100% Digital Campus',
                'bgGradient': 'from-slate-950 via-emerald-950 to-slate-900',
                'accentColor': 'emerald-400',
                'ctaText': 'Enter Student Portal',
                'ctaTab': 'student',
                'ctaSubSection': 'courses',
                'iconName': 'GraduationCap',
                'order': 3,
                'isActive': True,
            },
        ]

        page_content = {
            'portalBannerText': 'Edo State College of Agriculture, Science and Technology, Iguoriakhi',
            'portalBadgeText': 'Official Portal',
            'newsSectionKicker': 'Official Press Releases & College News',
            'newsSectionHeading': 'Latest from the Campus & Research Stations',
            'rectorName': 'Prof. Patrick O. Aghimien',
            'rectorTitle': 'Rector & Provost',
            'rectorInstitution': 'Edo State College of Agriculture, Science and Technology, Iguoriakhi',
            'rectorKicker': 'Leadership & Institutional Mission',
            'rectorHeadline': 'Fostering Practical Innovation in Agronomy, Food Security & Technology',
            'rectorParagraph1': 'At EDOCASTI, we are committed to producing graduates equipped with real-world technical competence. Our curricula blend rigorous classroom theory with mandatory field operations on our modernized 1,500-acre research farms, advanced science laboratories, and high-performance computing centers.',
            'rectorParagraph2': 'Through this portal, all institutional operations—from transparent online admissions, fee settlements, continuous assessment entries, and transcript issuance—are fully integrated, transparent, and auditable.',
            'rectorCtaText': 'Apply for 2025/2026 Session',
            'rectorAvatarEmoji': '👨‍🏫',
            'programmesSectionKicker': 'Academic Offerings',
            'programmesSectionHeading': 'Departments & Academic Programmes',
            'programmesSectionSubheading': 'Explore our departments and accredited National Diploma (ND) and Higher National Diploma (HND) programmes.',
            'calendarSectionKicker': 'Official Schedule',
            'calendarSectionHeading': '2025/2026 Academic Calendar Highlights',
            'calendarItems': [
                {
                    'id': 'cal-1',
                    'title': 'Admission & Screening',
                    'description': 'Online screening portal open for all UTME and direct ND/HND applicants across Edo State.',
                    'statusLabel': 'Ongoing',
                },
                {
                    'id': 'cal-2',
                    'title': 'Course Registration & Lectures',
                    'description': 'Course enrollment, timetable release, and mandatory farm workshop inductions for ND I and ND II.',
                    'statusLabel': 'Registration Open',
                },
                {
                    'id': 'cal-3',
                    'title': 'Continuous Assessment & Exams',
                    'description': 'Continuous assessment tests (40%), followed by semester written and laboratory practical examinations (60%).',
                    'statusLabel': 'Scheduled',
                },
            ],
            'faqSectionKicker': 'Help & Guidance',
            'faqSectionHeading': 'Frequently Asked Questions',
            'faqs': [
                {
                    'id': 'faq-1',
                    'q': 'What are the basic admission requirements for National Diploma (ND) programmes?',
                    'a': 'Candidates must possess at least five (5) credit passes in SSCE/WAEC/NECO/NABTEB at not more than two sittings, including English Language, Mathematics, and three science subjects relevant to the chosen course (such as Agricultural Science/Biology, Chemistry, Physics).',
                },
                {
                    'id': 'faq-2',
                    'q': 'Is the admission form screening done entirely online?',
                    'a': 'Yes. Eligible candidates complete the online biodata, enter their verified O-Level grades, upload documents, and track their screening status directly through this portal.',
                },
                {
                    'id': 'faq-3',
                    'q': 'Where is the main campus of EDOCASTI located?',
                    'a': 'The college main campus is located along Benin-Lagos Expressway at Iguoriakhi, Ovia South-West LGA, Edo State, Nigeria, equipped with research farms and demonstration facilities.',
                },
                {
                    'id': 'faq-4',
                    'q': 'How do admitted students receive their admission letters and matriculate?',
                    'a': 'Once an applicant receives a provisional offer on the portal, they accept the offer online, settle the institutional acceptance fee, receive their matriculation number, and print their official admission letter.',
                },
            ],
            'footerBrandTitle': 'EDOCASTI PORTAL',
            'footerBrandSubtitle': 'Edo State College of Agriculture, Science & Technology, Iguoriakhi',
            'footerDescription': 'Official integrated educational management information system for Iguoriakhi Main Campus, Edo State, Nigeria. Accredited by NBTE.',
            'footerLocationHeading': 'Main Campus Location',
            'footerLocationAddress': 'Iguoriakhi Main Campus, Benin-Lagos Expressway, Ovia South-West LGA, Edo State, Nigeria.',
            'footerContactHeading': 'Helpdesk & Admissions',
            'sectionOrder': ['hero', 'news', 'rector', 'programmes', 'calendar', 'faqs', 'footer'],
            'hiddenSections': [],
            'customSections': [],
        }

        return copy.deepcopy({
            'settings': settings,
            'users': users,
            'departments': departments,
            'programmes': programmes,
            'courses': courses,
            'applications': applications,
            'students': students,
            'registrations': registrations,
            'results': results,
            'feeSchedules': fee_schedules,
            'invoices': invoices,
            'payments': payments,
            'attendance': attendance,
            'supportTickets': support_tickets,
            'auditLogs': audit_logs,
            'newsArticles': news_articles,
            'progressionHistory': [],
            'sliderSlides': slider_slides,
            'pageContent': page_content,
            'issuedDocuments': [],
            'feeCatalogItems': [],
            'programFeeSchedules': [],
            'programFeeScheduleItems': [],
            'studentFeeObligations': [],
            'studentPayments': [],
            'studentPaymentAllocations': [],
        })


db = DatabaseEngine()
