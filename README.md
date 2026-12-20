# WinterChat

WinterChat mengirim chat antar-pemain melalui WebSocket, jadi pemain dapat memakai chat bawaan Minecraft dari server yang berbeda. Mod ini berjalan di sisi client; server Minecraft tidak memerlukan plugin atau mod WinterChat.

Pesan yang diawali `!` hanya dikirim ke backend WinterChat. Pesan biasa tetap mengikuti jalur chat server Minecraft. Pesan WinterChat masuk ditambahkan sebagai pesan sistem ke chat vanilla, bukan sebagai pesan pemain server.

## Komponen

- Fabric client mod untuk Minecraft Java 1.21.11, Java 21 atau lebih baru.
- Fabric Loader 0.20.1 atau lebih baru dan Fabric API `0.141.7+1.21.11`.
- Backend Node.js 20 atau lebih baru dengan WebSocket (`ws`).
- Mode default `AUTH_MODE=mojang` memakai challenge sekali pakai. Client meminta session server Mojang untuk menandatangani challenge menggunakan sesi Minecraft yang aktif. Backend meminta verifikasi challenge ke Mojang dan memakai UUID serta username dari profil terverifikasi. Access token Minecraft tidak dikirim ke backend WinterChat dan tidak disimpan oleh mod.
- Mode `AUTH_MODE=offline` menerima username dari launcher tanpa verifikasi Mojang, sehingga pemain offline/crack bisa masuk. Nama bisa dipalsukan dan siapa pun yang tahu URL WebSocket dapat bergabung. Backend menampilkan peringatan saat mode ini aktif. Gunakan hanya jika Anda menerima risiko tersebut.

Chat global memakai room `global` secara default. `/wchat room <nama>` memindahkan chat ke room tersebut; jalankan `/wchat room global` untuk kembali. Daftar pemain menampilkan username yang sedang online. Pada mode Mojang, backend memverifikasi username; pada mode offline, nama tidak diverifikasi. Pesan pribadi hanya terkirim ke penerima yang sedang online.

Riwayat disimpan lokal di `config/winterchat-history.tsv`, maksimal 1000 pesan. Isinya mencakup pesan pribadi dan tidak dienkripsi; lindungi file tersebut jika perangkat dipakai bersama.

## Build mod

Dari folder project, jalankan di PowerShell:

```powershell
.\gradlew.bat build
```

JAR Fabric yang dihasilkan:

```text
build\libs\winterchat-1.0.0.jar
```

Untuk tes backend:

```powershell
Set-Location backend
npm.cmd ci
npm.cmd test
```

## Deploy backend ke Render

1. Push folder project ini ke repository GitHub milik Anda.
2. Di Render, buat Web Service dari repository tersebut dan pilih `render.yaml` sebagai blueprint.
3. Pastikan root directory backend adalah `backend`, build command `npm ci`, dan start command `npm start`. File `render.yaml` sudah menetapkan nilai itu.
4. Tunggu health check `/health` berhasil. Render memberi URL HTTPS untuk service tersebut. Salin hostname-nya, tanpa menambahkan token atau secret.
5. Untuk koneksi mod, ubah URL HTTPS itu menjadi `wss://<hostname>/ws`, misalnya `wss://winterchat-backend-example.onrender.com/ws`.

Untuk menjalankan backend lokal, dari folder project jalankan:

```powershell
Set-Location backend
npm.cmd ci
npm.cmd start
```

Server lokal melayani health check di `http://localhost:3000/health` dan WebSocket di `ws://localhost:3000/ws`.

Backend memakai `PORT` dari Render. Pengaturan opsional lewat environment:

| Variable | Default | Fungsi |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | Alamat bind server |
| `PORT` | `3000` | Port HTTP dan WebSocket |
| `AUTH_MODE` | `mojang` | `mojang` memverifikasi akun dengan Mojang; `offline` menerima username tanpa autentikasi akun |
| `AUTH_TIMEOUT_MS` | `15000` | Batas waktu autentikasi |
| `CONNECTION_RATE_CAPACITY` | `30` | Burst koneksi per alamat IP |
| `CONNECTION_RATE_REFILL_MS` | `1000` | Interval pemulihan token koneksi |
| `AUTH_RATE_CAPACITY` | `5` | Burst autentikasi per alamat |
| `AUTH_RATE_REFILL_MS` | `10000` | Interval pemulihan token autentikasi |
| `MESSAGE_RATE_CAPACITY` | `8` | Burst pesan per identitas |
| `MESSAGE_RATE_REFILL_MS` | `1500` | Interval pemulihan token pesan |
| `ALLOWED_ORIGINS` | kosong | Origin browser yang diizinkan, dipisahkan koma. Client Minecraft tidak mengirim Origin. |

Render Free dapat menghentikan service yang tidak aktif. Koneksi pertama setelah service tidur dapat tertunda; client akan mencoba menyambung ulang otomatis. Backend tidak menyimpan chat atau antrean untuk pemain offline.

Untuk memakai mode offline pada VPS atau Render, atur environment variable `AUTH_MODE` ke `offline`, lalu restart/redeploy backend. Client membaca mode dari backend saat tersambung; tidak perlu mengubah file konfigurasi client. Mode ini tidak membatasi akses ke anggota clan dan tidak mengikat username ke identitas pemain.

## Konfigurasi client

1. Pasang Fabric Loader untuk Minecraft 1.21.11 dan Fabric API yang cocok di setiap client pemain.
2. Salin `winterchat-1.0.0.jar` ke folder `mods` pada setiap instalasi Minecraft.
3. Jalankan Minecraft sekali. Mod membuat `config/winterchat.properties`.
4. Isi `serverUrl` dengan alamat WebSocket backend, contoh:

   ```properties
   serverUrl=wss://winterchat-backend-example.onrender.com/ws
   autoConnect=false
   ```

5. Simpan file, lalu jalankan `/wchat connect`. Setiap pemain yang ingin menggunakan WinterChat perlu memasang mod dan memakai URL backend yang sama.

Untuk backend lokal, gunakan `serverUrl=ws://localhost:3000/ws`. Client hanya menerima `ws://` pada loopback; koneksi ke host lain harus memakai `wss://`.

## Command

| Command | Fungsi |
| --- | --- |
| `/wchat` atau `/wchat help` | Petunjuk |
| `/wchat connect` | Hubungkan ke backend |
| `/wchat disconnect` | Putuskan koneksi dan hentikan reconnect |
| `/wchat status` | Lihat status koneksi |
| `/wchat room <nama>` | Pindah ke room |
| `/wchat list` | Tampilkan pemain online |
| `/wchat msg <username> <pesan>` | Kirim pesan pribadi |
| `/wchat history` | Tampilkan 20 pesan terakhir |

Ketik `!Halo semuanya!` untuk mengirim pesan ke room aktif. Prefix `!` dipotong sebelum dikirim. Pesan yang tidak memakai prefix tetap dikirim ke chat server seperti biasa. Pesan pribadi dan pesan room tidak pernah dikirim ke server Minecraft.

## Testing

Tes otomatis backend dijalankan dengan `npm test`. Tes memeriksa validasi room, rate limiter, autentikasi Mojang mock dan mode offline untuk protokol WebSocket, broadcast global tanpa echo ganda, deduplikasi, dan PM.

Tes dua akun Minecraft sungguhan belum dijalankan dari lingkungan build ini karena memerlukan akun yang sudah login, dua client, dua server, dan backend Render yang telah Anda deploy. Untuk mengujinya:

1. Jalankan dua client terpisah dengan mod dan URL backend yang sama, lalu sambungkan ke server Minecraft yang berbeda.
2. Pastikan `/wchat status` menunjukkan `Connected` pada kedua client.
3. Kirim pesan `!uji global` dari satu client dan pastikan pesan muncul sekali pada client lainnya.
4. Kirim pesan tanpa `!` dan pastikan pesan hanya mengikuti chat server yang sedang dipakai.
5. Pindahkan client ke room berbeda, lalu pastikan chat room tidak muncul di room lain. Kembalikan keduanya ke `global` untuk chat umum.
6. Jalankan `/wchat list`, lalu `/wchat msg <username> pesan privat`; pastikan PM hanya terlihat oleh pengirim dan penerima.
7. Matikan backend sementara untuk melihat status dan reconnect, kemudian hidupkan lagi.
8. Periksa file `config/winterchat-history.tsv` dan `/wchat history` untuk riwayat lokal.

## Batasan operasional

Mode Mojang membutuhkan sesi akun Minecraft Java yang valid dan akses ke session server Mojang. Mode offline tidak memverifikasi nama pemain dan dapat menerima siapa pun yang mengetahui URL backend. Daftar online hanya memuat pemain yang sedang tersambung. Pesan untuk pemain offline tidak disimpan. Versi Free Render dapat mengalami cold start. Jangan membagikan file riwayat lokal jika berisi PM.
