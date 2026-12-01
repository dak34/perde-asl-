# Perde

Önce sohbet, yüz sonra. Kadın mı erkek mi belli, kim olduğun belli değil. Altı kademede açılan, gerçek zamanlı anonim tanışma sitesi.

## Neler çalışıyor

- Kadın ile erkek eşleştirilir. Hesap, e-posta, telefon, fotoğraf yok.
- Altı kademe: Yazışma, İlgi alanları (20 sn seçim), Ses kaydı (en fazla 7 sn, tarayıcıda değiştirilir), Günün sorusu, Instagram (20 sn), Gerçek flört (3 dk).
- Her kademede 1 dakika sohbet. 8 ya da daha fazla ortak ilgi alanı varsa 1,5 dakika.
- Süre dolunca ikiniz de "Devam et" derseniz sonraki kademe açılır, yoksa tanışma biter.
- +1 dakika ve "süreyi bitir" yalnızca ikiniz de onaylarsanız çalışır.
- Instagram paylaşmak zorunlu değil. Yalnızca biri paylaşırsa 45 saniyelik son söz bölümü açılır. İkiniz de paylaşırsanız perde ortadan ikiye açılır.
- Şikayet ve engelleme. 3 farklı kişiden şikayet alan cihaz 24 saat engellenir.
- Bütün kararlar sunucuda verilir. Tarayıcı yalnızca sunucunun gösterdiğini çizer. Biri hileli istek gönderse bile karşı tarafın hesabını göremez.

## Bilgisayarında çalıştır

Node.js 18 ya da üstü gerekir.

```
npm install
npm start
```

Sonra http://localhost:3000 adresini aç. Kendi kendine denemek için iki ayrı kimlik gerekir. Aynı tarayıcının iki sekmesi aynı kişi sayılır. Biri normal pencerede, biri gizli pencerede aç. Kadın ve erkek olarak ayrı ayrı gir.

Süreleri kısaltıp denemek için (yalnızca test): `TIME_SCALE=0.25 npm start`. Bu, bütün süreleri dörtte birine indirir. Yayında kullanma.

## İnternette yayınla (Render, ücretsiz başlangıç)

1. Bu klasörü bir GitHub deposuna yükle.
2. render.com'da hesap aç, "New" ve "Blueprint" seç, depoyu göster. `render.yaml` her şeyi kendisi ayarlar.
3. Birkaç dakika sonra `https://perde-xxxx.onrender.com` gibi bir adres alırsın. HTTPS otomatik gelir. Mikrofon için HTTPS gerekir.
4. Kendi alan adını Render ayarlarından bağlayabilirsin.

Ücretsiz planda sunucu bir süre kullanılmayınca uyur, ilk ziyaret birkaç saniye gecikir. Sunucu yeniden başlarsa açık tanışmalar kesilir. Aynı anda tek sunucu çalışmalı, çünkü eşleştirme bellekte tutulur. Çok büyürsen eşleştirmeyi Redis gibi ortak bir yere taşımak gerekir.

## Şikayetler ve engeller

`data/` klasörüne yazılır:

- `reports.jsonl`: her şikayet için bir satır (neden, tarih, o tanışmadaki son 30 mesaj). Kimlikler kısaltılmış özet olarak tutulur.
- `bans.json`, `strikes.json`: engeller ve şikayet sayıları.

Ücretsiz Render planında bu klasör kalıcı değildir, yeniden başlatmada silinir. Şikayet kayıtlarını kaybetmek istemiyorsan kalıcı disk ekle (ücretli) ya da dosyaları düzenli indir.

## Yayına çıkmadan önce bil

- **Yaş ve cinsiyet doğrulanmıyor.** Yalnızca "18 yaşından büyüğüm" kutusu ve kullanıcının beyanı var. Gerçek bir dating sitesi için yaş doğrulama, gerekirse telefon doğrulama düşün.
- **Hukuki metinler.** Gizlilik bölümü ne saklandığını anlatıyor, ama KVKK aydınlatma metni ve kullanım koşulları için bir hukukçuya göstermelisin.
- **Moderasyon.** Şikayetleri okuyacak biri olmalı. Şu an bir yönetim paneli yok, dosyaları elle okursun.
- **İlk kullanıcı sorunu.** Eşleşmek için karşı cinsten biri aynı anda sırada olmalı. Siteyi duyurmadan önce birkaç kişiyle aynı saate buluşmak iyi olur.
- **Cihaz kimliği.** Engel, tarayıcıdaki rastgele kimliğe bağlı. Tarayıcı verisini silen biri engeli aşabilir.
- **Ses.** Ses, tarayıcıda hız değiştirilerek (Derin, İnce) ya da halka modülasyonla (Robot) değiştirilir. Bu sesi gizler ama kusursuz bir anonimlik garantisi değildir.

## Dosyalar

- `server.js`: eşleştirme, odalar, süre ve onay motoru, şikayet.
- `index.html`: bütün arayüz (server.js ile aynı klasörde durmalı).
- `render.yaml`: Render için kurulum.
