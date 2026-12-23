/** A message as every mail source hands it over: headers, never a body. */

export type Address = {
  /** Lower case. */
  address: string
  /** Empty when the sender gave none. */
  name: string
}

export type MailHeaders = {
  /** Where it was read: a folder and the server's number for it there. */
  ref: string
  folder: string
  /**
   * The server's own id for the message, the same in every folder that
   * holds it, or null where the server has none.
   */
  serverId: string | null
  /** The sender's `Message-ID`, or null when there is no usable one. */
  messageId: string | null
  /** `In-Reply-To` and `References`, nearest last, without repeats. */
  replyTo: string[]
  receivedAt: number
  sizeBytes: number
  unread: boolean
  from: Address | null
  to: Address[]
  cc: Address[]
  subject: string
  /** The `List-Id`'s identifier, for mail sent through a list. */
  listId: string | null
  /** It says of itself that a program sent it, or to many people at once. */
  automated: boolean
  /** Read from the Sent folder. */
  sent: boolean
}
