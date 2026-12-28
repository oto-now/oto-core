### Assistants
- A file sent by `upload.link`, returned by a connector or imported is refused when its content is not of the type of its extension; the refusal says which format it holds and what to do. A connector that returned such a file is named as the cause (`file_type_refused`), not the arguments of the call.

### Hosts
- Server: the start of every deposited file is compared with the type of its extension, before the file is ready: `invalid_arguments`, reason `content_mismatch`; an image or a sound saved under the extension of another image or sound format is admitted, the types of a host reader are not checked. Files already stored are not touched.
- API: `POST files/<id>/complete` and `POST transit-files/<id>/complete` may answer `invalid_arguments` with `details.reason: "content_mismatch"`; the upload is then removed. The server reads the first 4,096 bytes of the object with a `Range` request on a signed read URL.
