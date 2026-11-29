#!/usr/bin/env bash
set -euo pipefail

source_dir=$1
shift

"$source_dir/configure" "$@" \
  --disable-everything --disable-autodetect --disable-network --disable-debug --disable-doc \
  --disable-ffplay --enable-small --enable-libdav1d --enable-decoder=libdav1d \
  --enable-protocol=file,pipe \
  --enable-demuxer=mov,matroska,avi,mpegts,mpegps,flv,asf,ogg,wav,mp3,flac,aac,aiff,caf,ac3,eac3,amr,ape,au,ivf \
  --enable-decoder=h264,hevc,vvc,mpeg1video,mpeg2video,mpeg4,h263,h263p,flv,vc1,wmv1,wmv2,wmv3,vp6,vp6a,vp6f,vp8,vp9,mjpeg,mjpegb,prores,prores_raw,dnxhd,rawvideo,qtrle,dvvideo,theora,ffv1,msmpeg4v1,msmpeg4v2,msmpeg4v3,aac,aac_latm,mp1,mp2,mp3,mp3float,ac3,eac3,alac,flac,vorbis,opus,ape,amrnb,amrwb,wavpack,wmav1,wmav2,wmapro,wmalossless,dca,truehd,wrapped_avframe \
  --enable-decoder='pcm*,adpcm*' \
  --enable-parser=aac,aac_latm,ac3,adpcm_ima_wav,av1,dca,flac,h263,h264,hevc,mjpeg,mpeg4video,mpegaudio,mpegvideo,opus,vorbis,vp8,vp9,vc1,vvc \
  --enable-filter=scale,scdet,setsar,settb,showinfo,trim,reverse,format,aformat,aresample,atrim,null,anull,vflip,hflip,transpose,rotate,color,testsrc2,sine,concat,select \
  --enable-indev=lavfi --enable-muxer=null,rawvideo,pcm_f32le,mp4,wav \
  --enable-encoder=rawvideo,pcm_f32le,pcm_s16le,mpeg4,aac,wrapped_avframe
