{{- define "triage.labels" -}}
app.kubernetes.io/part-of: triage
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{- define "triage.image" -}}
{{ .root.Values.image.registry }}/{{ .root.Values.image.owner }}/triage-{{ .app }}:{{ .root.Values.image.tag }}
{{- end -}}
