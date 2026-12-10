export type UserRole = 'super_admin' | 'school_admin' | 'student';

export interface User {
  id: string;
  username: string;
  role: UserRole;
  passwordHash: string;
  mustChangePassword: boolean;
  schoolId?: string;
  schoolName?: string;
  // Student attributes
  studentName?: string;
  className?: string;
  section?: string;
  schoolAdmissionNumber?: string;
  uniqueStudentId?: string; // App number
  createdAt: string;
  updatedAt: string;
}

export interface School {
  id: string;
  name: string;
  code: string;
  createdAt: string;
}
