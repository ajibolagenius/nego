import { redirect } from 'next/navigation'
import { validateAdmin } from '@/lib/admin/validation'

export default async function HiddenAuthPage() {
    const { isValid } = await validateAdmin()
    if (isValid) {
        redirect('/hidden/talents')
    }
    redirect('/login?redirect=' + encodeURIComponent('/hidden/talents'))
}
