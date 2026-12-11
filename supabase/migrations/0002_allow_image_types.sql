-- スプレッドシートからの移行で、PNG などの写真も受け付けられるようにする(画面からの登録は従来どおりJPEG)
update storage.buckets
   set allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/gif']
 where id = 'equipment-photos';
