# BestLaundry Owner

Frontend HTML/CSS/JavaScript untuk pemilik. Folder `bestlaundry-employe` adalah alamat terpisah untuk aplikasi karyawan dan saat ini hanya placeholder.

## Konfigurasi

1. Buat project Supabase.
2. Isi `config.js` pada `bestlaundry-owner` dengan `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `OWNER_APP_URL`, dan `EMPLOYEE_APP_URL`.
3. Jalankan `supabase/schema.sql` pada SQL Editor Supabase.
4. Aktifkan Google provider pada Supabase Authentication > Providers.
5. Tambahkan redirect URL `OWNER_APP_URL` pada Supabase Authentication > URL Configuration.
6. Login Google pertama kali, lalu jalankan bootstrap owner pada SQL Editor dengan mengganti `GANTI_ALAMAT_GMAIL`.
7. Deploy Edge Functions `manage-employee` dan `manage-package` dengan `SUPABASE_SERVICE_ROLE_KEY` otomatis tersedia pada Supabase.
8. Hosting statis: deploy folder `bestlaundry-owner` ke host/domain pemilik dan folder `bestlaundry-employe` ke host/domain karyawan.

## Catatan

- Frontend tidak menyimpan service-role key.
- Akun karyawan dibuat oleh Edge Function `manage-employee`.
- Password sementara dibuat otomatis dan ditampilkan satu kali.
- Menonaktifkan karyawan memakai Supabase Auth ban; mengaktifkan kembali menghapus ban.
- Status global awal adalah Diterima, Dicuci, Disetrika, Selesai. Status khusus dapat ditambahkan per paket.
- Laporan membaca tabel `transactions`. Aplikasi karyawan tahap berikutnya akan mengisi tabel ini.
- Export Excel memakai SheetJS CDN.
