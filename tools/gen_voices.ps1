# 生成法官专用语音：SAPI(Huihui) -> 16k 单声道 WAV -> 裁剪静音 -> audio/<id>.wav
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$outDir = Join-Path $root 'audio'
$rawDir = Join-Path $env:TEMP 'ww_raw'
Remove-Item $rawDir -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $outDir, $rawDir | Out-Null

# ---------- 静音裁剪 ----------
$cs = @'
using System;
using System.IO;
public static class WavTrim {
    public static int Trim(string inFile, string outFile, int threshold, int padMs) {
        byte[] b = File.ReadAllBytes(inFile);
        int p = 12, rate = 16000, ch = 1, bits = 16, dataOff = -1, dataLen = 0;
        while (p + 8 <= b.Length) {
            string id = System.Text.Encoding.ASCII.GetString(b, p, 4);
            int sz = BitConverter.ToInt32(b, p + 4);
            if (id == "fmt ") { ch = BitConverter.ToInt16(b, p + 10); rate = BitConverter.ToInt32(b, p + 12); bits = BitConverter.ToInt16(b, p + 22); }
            if (id == "data") { dataOff = p + 8; dataLen = sz; if (dataOff + dataLen > b.Length) dataLen = b.Length - dataOff; break; }
            p += 8 + sz + (sz & 1);
        }
        if (dataOff < 0) throw new Exception("no data chunk: " + inFile);
        int bps = bits / 8, frame = bps * ch, frames = dataLen / frame;
        int first = 0, last = frames - 1;
        for (int i = 0; i < frames; i++) { if (Math.Abs((int)BitConverter.ToInt16(b, dataOff + i * frame)) > threshold) { first = i; break; } }
        for (int i = frames - 1; i >= 0; i--) { if (Math.Abs((int)BitConverter.ToInt16(b, dataOff + i * frame)) > threshold) { last = i; break; } }
        int pad = rate * padMs / 1000;
        first = Math.Max(0, first - pad); last = Math.Min(frames - 1, last + pad);
        int n = last - first + 1, outLen = n * frame, fade = Math.Min(rate * 5 / 1000, n / 4);
        using (var o = new FileStream(outFile, FileMode.Create)) {
            var w = new BinaryWriter(o);
            w.Write(System.Text.Encoding.ASCII.GetBytes("RIFF")); w.Write(36 + outLen); w.Write(System.Text.Encoding.ASCII.GetBytes("WAVE"));
            w.Write(System.Text.Encoding.ASCII.GetBytes("fmt ")); w.Write(16); w.Write((short)1); w.Write((short)ch); w.Write(rate);
            w.Write(rate * ch * bps); w.Write((short)(ch * bps)); w.Write((short)bits);
            w.Write(System.Text.Encoding.ASCII.GetBytes("data")); w.Write(outLen);
            for (int i = 0; i < n; i++) {
                short s = BitConverter.ToInt16(b, dataOff + (first + i) * frame);
                double g = 1.0;
                if (i < fade) g = (double)(i + 1) / fade; else if (i > n - fade) g = (double)(n - i) / fade;
                for (int c = 0; c < ch; c++) w.Write((short)(s * g));
            }
        }
        return outLen;
    }
}
'@
$csPath = Join-Path $env:TEMP 'wavtrim.cs'
[IO.File]::WriteAllText($csPath, $cs, (New-Object Text.UTF8Encoding($true)))
Add-Type -Path $csPath
Add-Type -AssemblyName System.Speech

$lines = [ordered]@{
  'night_start'   = '天黑请闭眼'
  'vigil'         = '天黑请闭眼，请所有玩家闭眼，不要发出声音'
  'guard'         = '守卫请睁眼，请选择你要守护的玩家'
  'guard_close'   = '守卫请闭眼'
  'wolf'          = '狼人请睁眼，请确认你的队友，并选择今晚要击杀的目标'
  'wolf_later'    = '狼人请睁眼，请选择今晚要击杀的目标'
  'wolf_kill'     = '请狼人确认今晚要击杀的目标'
  'wolf_close'    = '狼人请闭眼'
  'witch'         = '女巫请睁眼，今晚死亡的玩家是他，你要使用解药吗'
  'witch_open'    = '女巫请睁眼'
  'witch_die'     = '昨夜他死了，请问是否使用解药，是否使用毒药'
  'witch_nodie'   = '昨夜没有人死亡，请问是否使用毒药'
  'witch_poison'  = '你要使用毒药吗'
  'witch_close'   = '女巫请闭眼'
  'seer'          = '预言家请睁眼，请选择你要查验的玩家'
  'seer_close'    = '预言家请闭眼'
  'hunter'        = '猎人请睁眼，你可以开枪带走一名玩家'
  'hunter_close'  = '猎人请闭眼'
  'hunter_die'    = '猎人已出局，是否发动技能，带走一名玩家'
  'hunter_ask'    = '是否发动技能'
  'hunter_shoot'  = '猎人发动技能，带走了'
  'hunter_skip'   = '猎人放弃开枪'
  'explode'       = '白狼王自爆，带走了'
  'exiled_out'    = '被放逐出局，是否发动技能，请发表遗言'
  'day'           = '天亮了，请大家睁眼'
  'peace'         = '昨晚是平安夜，没有玩家死亡'
  'death'         = '昨晚死亡的玩家是'
  'sheriff_signup'= '警长竞选开始，请想要竞选警长的玩家举手'
  'sheriff_speech'= '请警长候选人依次发言'
  'sheriff_vote'  = '请为警长候选人投票'
  'speech'        = '请各位玩家依次发言'
  'speech_one'    = '请一号玩家开始发言'
  'vote'          = '请投票，选出你要放逐的玩家'
  'vote_end'      = '投票结束，请等待结果'
  'exile'         = '你已被放逐，请发表遗言'
  'last_words'    = '请出局的玩家发表遗言'
  'quiet'         = '请保持安静'
  'reveal'        = '请各位玩家查看自己的身份牌'
  'wake'          = '请该玩家睁眼'
  'close'         = '请闭眼'
  'end'           = '游戏已经结束，感谢各位参与'
}
$nums = @('一','二','三','四','五','六','七','八','九','十','十一','十二','十三','十四','十五','十六','十七','十八')
for ($i = 0; $i -lt $nums.Count; $i++) { $lines['num_' + ($i + 1)] = $nums[$i] + '号' }
$lines['num_dead_2'] = '和'   # 连接词

$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synth.SelectVoice('Microsoft Huihui Desktop')
$synth.Rate = -1

$total = 0
foreach ($k in $lines.Keys) {
  $raw = Join-Path $rawDir ($k + '.wav')
  $synth.SetOutputToWaveFile($raw, $fmt)
  $synth.Speak($lines[$k])
  $synth.SetOutputToNull()
  $dst = Join-Path $outDir ($k + '.wav')
  $null = [WavTrim]::Trim($raw, $dst, 220, 70)
  $total += (Get-Item $dst).Length
}
$synth.Dispose()
Remove-Item $rawDir -Recurse -Force
Write-Output ("generated {0} clips, total {1:N0} bytes ({2:N2} MB)" -f $lines.Count, $total, ($total / 1MB))
